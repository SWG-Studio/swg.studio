export function WorkspaceGuide({connect}: {workspace:string, connect:()=>void}) {
  return <section className="avatar-tool">
    <h3>Build a Star Wars Galaxies asset</h3>
    <p><strong>Open the TRE library.</strong> Choose the game folder so the editor can resolve meshes, textures, skeletons and shaders together. Start with Whole models or Outfits.</p>
    <p><strong>Edit the asset.</strong> Use Rigging on a native skeleton to inspect bones, shaders and animation events. For a new prop or weapon, use Model from parts.</p>
    <p><strong>Try an animation.</strong> In Animations, pick a rig, filter by Model table and click a clip. Scrub or loop the preview. Enable Travel to include root movement. Assign to timeline starts at frame zero. Select a bone to edit its keys.</p>
    <p><strong>Play a state.</strong> With a whole model open, choose Animations → State machine. Set the destination and speed, choose a mapped action and play. Review the source files and events before assigning the sequence.</p>
    <p><strong>Browse game files.</strong> In TRE library → All files, filter by type, select an original and open its fields. Choose Apply field, then Add to patch before switching files.</p>
    <p><strong>Review Source files.</strong> Check dependencies and detail levels before packing. Save an editable project separately.</p>
    <p><strong>Pack for the client.</strong> Use Pack NPC for a rig or Pack asset for a prop. GLB is for interchange. Test the resulting TRE on the intended client build before distribution.</p>
    <button className="secondary wide" onClick={connect}>Connect Agent</button>
  </section>
}
