"""Builds the small ONNX graphs that run SkinTokens in the browser.

The graphs hold no weights. manifest.json lists where each weight sits in the official
checkpoint, so the studio can read them from Hugging Face and pack them itself.

  curl -LO https://huggingface.co/VAST-AI/SkinTokens/resolve/<revision>/<file>
  python3 -I tools/autorig/build.py grpo_1400.ckpt public/autorig
"""
import collections
import json
import pickle
import struct
import sys
import zipfile

import numpy as np
from onnx import TensorProto as T, helper as h

REVISION = '79736cad0fd84de384d5eede659b4ebd24effe33'
FILE = 'experiments/articulation_xl_quantization_256_token_4/grpo_1400.ckpt'
BLOCK = 32
ROPE = 4096


def tensors(path):
    """Finds each tensor's bytes. The pickle is untrusted, so no class in it is ever loaded."""
    Storage = collections.namedtuple('Storage', 'kind key')

    class Ignored:
        def __init__(self, *a, **k): pass
        def __call__(self, *a, **k): return self
        def __setstate__(self, state): pass
        def __setitem__(self, key, value): pass
        def append(self, value): pass

    class Reader(pickle.Unpickler):
        def find_class(self, module, name):
            if name == '_rebuild_tensor_v2': return lambda storage, start, size, stride, *a: (storage, start, size, stride)
            if name == '_rebuild_parameter': return lambda data, *a: data
            if name == 'OrderedDict': return collections.OrderedDict
            return name if name.endswith('Storage') else Ignored

        def persistent_load(self, pid): return Storage(pid[1], pid[2])

    archive = zipfile.ZipFile(path)
    index = next(n for n in archive.namelist() if n.endswith('data.pkl'))
    found = {}
    with open(path, 'rb') as raw:
        for name, value in Reader(archive.open(index)).load()['state_dict'].items():
            (kind, key), start, shape, _ = value
            entry = archive.getinfo(f'{index[:-8]}data/{key}')
            assert kind == 'BFloat16Storage' and entry.compress_type == zipfile.ZIP_STORED
            raw.seek(entry.header_offset + 26)
            found[name] = entry.header_offset + 30 + sum(struct.unpack('<HH', raw.read(4))) + start * 2, list(shape)
    return found


class Graph:
    def __init__(self, name, source, bits=8):
        self.name, self.source, self.bits = name, source, bits
        self.nodes, self.inits, self.packed, self.constants = [], [], {}, {}
        self.at = self.count = 0

    def op(self, kind, *inputs, outputs=1, domain='', **attributes):
        self.count += 1
        names = [f'{kind}_{self.count}_{i}' for i in range(outputs)]
        self.nodes.append(h.make_node(kind, list(inputs), names, domain=domain, **attributes))
        return names[0] if outputs == 1 else names

    def constant(self, values, kind=T.INT64):
        key = (kind, tuple(values) if isinstance(values, (list, tuple)) else values)
        if key not in self.constants:
            name = self.constants[key] = f'c{len(self.constants)}'
            shape = [len(values)] if isinstance(values, (list, tuple)) else []
            self.inits.append(h.make_tensor(name, kind, shape, values if shape else [values]))
        return self.constants[key]

    def external(self, name, kind, shape, length, entry):
        if name in self.packed: return name
        tensor = T()
        tensor.name, tensor.data_type, tensor.data_location = name, kind, T.EXTERNAL
        tensor.dims.extend(shape)
        for key, value in (('location', self.name + '.bin'), ('offset', str(self.at)), ('length', str(length))):
            tensor.external_data.add(key=key, value=value)
        self.inits.append(tensor)
        self.packed[name] = {**entry, 'to': self.at, 'bytes': length}
        self.at += -(-length // 64) * 64
        return name

    def plain(self, name, shape=None):
        start, size = self.source[name]
        count = 1
        for n in size: count *= n
        return self.external(name, T.FLOAT, shape or size, count * 4, {'pack': 'float', 'from': [start], 'count': count})

    def linear(self, x, *names, bias=None):
        """A quantized matrix product. Several names stack their outputs."""
        starts, sizes = zip(*(self.source[n] for n in names))
        rows, columns = sum(s[0] for s in sizes), sizes[0][1]
        blocks, size = -(-columns // BLOCK), BLOCK * self.bits // 8
        name = names[0]
        entry = {'from': list(starts), 'rows': [s[0] for s in sizes], 'columns': columns, 'bits': self.bits}
        data = self.external(name, T.UINT8, [rows, blocks, size], rows * blocks * size, {'pack': 'blocks', **entry})
        scale = self.external(name + '.scale', T.FLOAT, [rows * blocks], rows * blocks * 4, {'pack': 'scale'})
        y = self.op('MatMulNBits', x, data, scale, domain='com.microsoft', K=columns, N=rows, bits=self.bits, block_size=BLOCK)
        return self.op('Add', y, self.plain(bias)) if bias else y

    def norm(self, x, name, eps=1e-5):
        return self.op('LayerNormalization', x, self.plain(name + '.weight'), self.plain(name + '.bias'), epsilon=eps, axis=-1)

    def rms(self, x, name, eps=1e-6):
        return self.op('SimplifiedLayerNormalization', x, self.plain(name), epsilon=eps, axis=-1, stash_type=1)

    def heads(self, x, heads, parts, width):
        """The checkpoint stores each head's query, key and value side by side."""
        x = self.op('Reshape', x, self.constant([0, -1, heads, parts * width]))
        split = self.op('Split', x, self.constant([width] * parts), outputs=parts, axis=-1)
        return [self.op('Reshape', part, self.constant([0, -1, heads * width])) for part in split]

    def attend(self, heads, query, key, value, width=64):
        """Attention from plain operators. ONNX Runtime's MultiHeadAttention gives wrong answers on WebGPU."""
        split = self.constant([0, -1, heads, width])
        q, k, v = (self.op('Transpose', self.op('Reshape', x, split), perm=order) for x, order in ((query, [0, 2, 1, 3]), (key, [0, 2, 3, 1]), (value, [0, 2, 1, 3])))
        scores = self.op('Softmax', self.op('Mul', self.op('MatMul', q, k), self.constant(width ** -.5, T.FLOAT)), axis=-1)
        return self.op('Reshape', self.op('Transpose', self.op('MatMul', scores, v), perm=[0, 2, 1, 3]), self.constant([0, -1, heads * width]))

    def feed(self, x, first, second):
        y = self.op('Gelu', self.linear(x, first + '.weight', bias=first + '.bias'), domain='com.microsoft')
        return self.linear(y, second + '.weight', bias=second + '.bias')

    def save(self, folder, inputs, outputs):
        def info(name, kind, shape): return h.make_tensor_value_info(name, kind, shape)
        graph = h.make_graph(self.nodes, self.name, [info(*i) for i in inputs], [info(*o) for o in outputs], self.inits)
        model = h.make_model(graph, opset_imports=[h.make_opsetid('', 18), h.make_opsetid('com.microsoft', 1)], ir_version=9)
        with open(f'{folder}/{self.name}.onnx', 'wb') as f: f.write(model.SerializeToString(deterministic=True))
        return {'bytes': self.at, 'weights': list(self.packed.values())}

    def result(self, x, name):
        self.nodes.append(h.make_node('Identity', [x], [name]))


def waves(g, points, frequencies, phase=None):
    """Position features for points that carry a normal: position, sines, cosines, normal."""
    position, normal = g.op('Split', points, g.constant([3, 3]), outputs=2, axis=-1)
    wide = g.op('Unsqueeze', position, g.constant([3]))
    flat = g.constant([0, -1, 3 * len(frequencies)])
    angle = g.op('Reshape', g.op('Mul', wide, g.constant(frequencies, T.FLOAT)), flat)
    sine, cosine = g.op('Sin', angle), g.op('Cos', angle)
    if phase:
        half = g.op('Mul', wide, g.constant(3.14159265 / 2, T.FLOAT))
        shifted = g.op('Reshape', g.op('Add', half, g.constant(phase, T.FLOAT)), flat)
        sine, cosine = g.op('Add', sine, g.op('Sin', shifted)), g.op('Add', cosine, g.op('Cos', shifted))
    return g.op('Concat', position, sine, cosine, normal, axis=-1)


OCTAVES = [2.0 ** i for i in range(8)]
# The checkpoint was trained with these rounded to 16-bit floats.
SKIN_WAVES = [3.140625 * f for f in OCTAVES], [39.5, 31.5, 25.375, 20.875, 17.625, 15.25, 13.625, 12.5625]


def shape_graph(source, folder):
    g, at = Graph('shape', source), 'mesh_encoder.encoder.'
    def project(x): return g.linear(waves(g, x, OCTAVES), at + 'input_proj.weight', bias=at + 'input_proj.bias')
    data, x, c = project('points'), project('queries'), at + 'cross_attn.'
    query = g.linear(g.norm(x, c + 'ln_1'), c + 'attn.c_q.weight')
    key, value = g.heads(g.linear(g.norm(data, c + 'ln_2'), c + 'attn.c_kv.weight'), 8, 2, 64)
    x = g.op('Add', x, g.linear(g.attend(8, query, key, value), c + 'attn.c_proj.weight', bias=c + 'attn.c_proj.bias'))
    x = g.op('Add', x, g.feed(g.norm(x, c + 'ln_3'), c + 'mlp.c_fc', c + 'mlp.c_proj'))
    for i in range(8):
        b = f'{at}self_attn.resblocks.{i}.'
        qkv = g.heads(g.linear(g.norm(x, b + 'ln_1'), b + 'attn.c_qkv.weight'), 8, 3, 64)
        x = g.op('Add', x, g.linear(g.attend(8, *qkv), b + 'attn.c_proj.weight', bias=b + 'attn.c_proj.bias'))
        x = g.op('Add', x, g.feed(g.norm(x, b + 'ln_2'), b + 'mlp.c_fc', b + 'mlp.c_proj'))
    x = g.linear(g.norm(x, at + 'ln_post'), 'output_proj.0.weight', bias='output_proj.0.bias')
    g.result(g.rms(x, 'output_proj.1.weight', 2 ** -7), 'prefix')
    return g.save(folder, [('points', T.FLOAT, [1, 'points', 6]), ('queries', T.FLOAT, [1, 512, 6])], [('prefix', T.FLOAT, [1, 512, 896])])


def self_block(g, x, b):
    norm = g.norm(x, b + 'norm1')
    qkv = g.heads(g.linear(norm, *(f'{b}attn1.to_{k}.weight' for k in 'qkv')), 12, 3, 64)
    x = g.op('Add', x, g.linear(g.attend(12, *qkv), b + 'attn1.to_out.0.weight', bias=b + 'attn1.to_out.0.bias'))
    return g.op('Add', x, g.feed(g.norm(x, b + 'norm3'), b + 'ff.net.0.proj', b + 'ff.net.2'))


def cross_block(g, x, data, b):
    query = g.linear(g.norm(x, b + 'norm2'), b + 'attn2.to_q.weight')
    pair = g.linear(g.norm(data, b + 'attn2.norm_cross'), b + 'attn2.to_k.weight', b + 'attn2.to_v.weight')
    key, value = g.heads(pair, 12, 2, 64)
    x = g.op('Add', x, g.linear(g.attend(12, query, key, value), b + 'attn2.to_out.0.weight', bias=b + 'attn2.to_out.0.bias'))
    return g.op('Add', x, g.feed(g.norm(x, b + 'norm3'), b + 'ff.net.0.proj', b + 'ff.net.2'))


def surface_graph(source, folder):
    g, at = Graph('surface', source), 'vae.model.cond_encoder.'
    def project(x): return g.linear(waves(g, x, *SKIN_WAVES), at + 'proj_in.weight', bias=at + 'proj_in.bias')
    x = cross_block(g, project('queries'), project('points'), at + 'blocks.0.')
    for i in (1, 2): x = self_block(g, x, f'{at}blocks.{i}.')
    g.result(g.linear(g.norm(x, at + 'norm_out'), 'vae.model.cond_quant.weight', bias='vae.model.cond_quant.bias'), 'surface')
    return g.save(folder, [('points', T.FLOAT, [1, 'points', 6]), ('queries', T.FLOAT, [1, 384, 6])], [('surface', T.FLOAT, [1, 384, 512])])


def bones_graph(source, folder):
    g = Graph('bones', source)
    code = g.linear('codes', 'vae.model.FSQ.project_out.weight', bias='vae.model.FSQ.project_out.bias')
    count = g.op('Shape', 'codes', start=0, end=1)
    surface = g.op('Expand', 'surface', g.op('Concat', count, g.constant([1, 1]), axis=0))
    x = g.linear(g.op('Concat', code, surface, axis=1), 'vae.model.post_quant.weight', bias='vae.model.post_quant.bias')
    for i in range(10): x = self_block(g, x, f'vae.model.decoder.blocks.{i}.')
    g.result(x, 'features')
    return g.save(folder, [('codes', T.FLOAT, ['bones', 4, 5]), ('surface', T.FLOAT, [1, 384, 512])], [('features', T.FLOAT, ['bones', 388, 768])])


def weights_graph(source, folder):
    g, at = Graph('weights', source), 'vae.model.decoder.'
    x = g.linear(waves(g, 'points', *SKIN_WAVES), at + 'proj_query.weight', bias=at + 'proj_query.bias')
    count = g.op('Shape', 'features', start=0, end=1)
    x = g.op('Expand', x, g.op('Concat', count, g.constant([1, 1]), axis=0))
    x = g.norm(cross_block(g, x, 'features', at + 'blocks.10.'), at + 'norm_out')
    x = g.op('Add', g.op('MatMul', x, g.plain(at + 'proj_out.weight', [768, 1])), g.plain(at + 'proj_out.bias'))
    g.result(g.op('Sigmoid', g.op('Squeeze', x, g.constant([2]))), 'weights')
    return g.save(folder, [('points', T.FLOAT, [1, 'points', 6]), ('features', T.FLOAT, ['bones', 388, 768])], [('weights', T.FLOAT, ['bones', 'points'])])


def writer_graph(source, folder, bits=8, layers=28):
    """The language model that writes a skeleton, then its skin, as tokens."""
    g, x = Graph('writer', source, bits), 'embeds'
    cosine, sine = (g.external(k, T.FLOAT, [ROPE, 64], ROPE * 256, {'pack': k}) for k in ('cos', 'sin'))
    inputs, outputs = [('embeds', T.FLOAT, [1, 'tokens', 896]), ('last', T.INT32, [1]), ('total', T.INT32, [])], []
    for i in range(layers):
        b = f'transformer.model.layers.{i}.'
        norm = g.rms(x, b + 'input_layernorm.weight')
        def turn(name, heads):
            y = g.op('Reshape', g.linear(norm, f'{b}self_attn.{name}_proj.weight'), g.constant([0, -1, heads, 128]))
            return g.op('Reshape', g.rms(y, f'{b}self_attn.{name}_norm.weight'), g.constant([0, -1, heads * 128]))
        value = g.linear(norm, b + 'self_attn.v_proj.weight')
        past = [f'past.{i}.{k}' for k in ('key', 'value')]
        inputs += [(p, T.FLOAT, [1, 8, 'past', 128]) for p in past]
        present = [f'present.{i}.{k}' for k in ('key', 'value')]
        outputs += [(p, T.FLOAT, [1, 8, 'total', 128]) for p in present]
        g.nodes.append(h.make_node('GroupQueryAttention', [turn('q', 16), turn('k', 8), value, *past, 'last', 'total', cosine, sine],
            [f'attention.{i}', *present], domain='com.microsoft', num_heads=16, kv_num_heads=8, do_rotary=1))
        x = g.op('Add', x, g.linear(f'attention.{i}', b + 'self_attn.o_proj.weight'))
        norm = g.rms(x, b + 'post_attention_layernorm.weight')
        gate, up = (g.linear(norm, f'{b}mlp.{k}_proj.weight') for k in ('gate', 'up'))
        gate = g.op('Mul', gate, g.op('Sigmoid', gate))
        x = g.op('Add', x, g.linear(g.op('Mul', gate, up), b + 'mlp.down_proj.weight'))
    x = g.op('Slice', x, g.constant([-1]), g.constant([2 ** 62]), g.constant([1]))
    g.result(g.linear(g.rms(x, 'transformer.model.norm.weight'), 'transformer.lm_head.weight'), 'logits')
    return g.save(folder, inputs, [('logits', T.FLOAT, [1, 1, 33036]), *outputs])


if __name__ == '__main__':
    checkpoint, folder = sys.argv[1:3]
    source = tensors(checkpoint)
    graphs = {name: build(source, folder) for name, build in
              (('shape', shape_graph), ('surface', surface_graph), ('writer', writer_graph), ('bones', bones_graph), ('weights', weights_graph))}
    checks, raw = {}, np.memmap(checkpoint, np.uint8, 'r')
    for name, graph in graphs.items():
        parts = [(w['from'][0], w['count']) for w in graph['weights'] if w['pack'] == 'float']
        parts += [(at, rows * w['columns']) for w in graph['weights'] if w['pack'] == 'blocks' for at, rows in zip(w['from'], w['rows'])]
        checks[name] = sum(int(np.frombuffer(raw[at:at + n * 2].tobytes(), '<u2').sum(dtype=np.uint64)) for at, n in parts) % 2 ** 32
    with open(folder + '/manifest.json', 'w') as f:
        json.dump({'url': f'https://huggingface.co/VAST-AI/SkinTokens/resolve/{REVISION}/{FILE}', 'size': len(raw),
                   'checks': checks, 'graphs': graphs}, f, separators=(',', ':'))
