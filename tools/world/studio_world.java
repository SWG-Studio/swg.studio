package script.content_tools;

import script.dictionary;
import script.obj_id;
import script.location;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

// Attach to a single stationary controller on the private development planet.
public class studio_world extends script.base_script {
    private static final Path DIR = Paths.get("studio-world");
    private static final List<obj_id> live = new ArrayList<obj_id>();
    private static String revision = "";

    public int OnInitialize(obj_id self) throws InterruptedException {
        messageTo(self, "studioWorldTick", null, 1.0f, false);
        return SCRIPT_CONTINUE;
    }

    public int studioWorldTick(obj_id self, dictionary params) throws InterruptedException {
        messageTo(self, "studioWorldTick", null, 1.0f, false);
        try {
            refresh(self);
        } catch (Exception ex) {
            LOG("studio_world", ex.toString());
        }
        return SCRIPT_CONTINUE;
    }

    private static synchronized void refresh(obj_id self) throws Exception {
        List<String> lines = Files.readAllLines(DIR.resolve("objects.txt"), StandardCharsets.UTF_8);
        String head = lines.get(0);
        String zone = getLocation(self).area;
        if (!head.startsWith("source " + zone + " ")) return;
        if (!revision.equals(head)) {
            List<obj_id> next = new ArrayList<obj_id>();
            try {
                for (int i = 1; i < lines.size(); i++) {
                    String[] row = lines.get(i).split(" ");
                    location p = new location(Float.parseFloat(row[3]), Float.parseFloat(row[4]), Float.parseFloat(row[5]), zone);
                    obj_id prop = createObject(row[2], p);
                    if (!isIdValid(prop)) throw new IllegalStateException("Template refused");
                    next.add(prop);
                    setQuaternion(prop, Float.parseFloat(row[6]), Float.parseFloat(row[7]),
                        Float.parseFloat(row[8]), Float.parseFloat(row[9]));
                }
            } catch (Exception failure) {
                for (obj_id prop : next) destroyObject(prop);
                throw failure;
            }
            for (obj_id prop : live) destroyObject(prop);
            live.clear();
            live.addAll(next);
            revision = head;
        }
        Path request = DIR.resolve("request.txt"), receipt = DIR.resolve("receipt.txt");
        if (!Files.exists(request)) return;
        byte[] proof = Files.readAllBytes(request);
        if (new String(proof, StandardCharsets.UTF_8).startsWith(head + " ") &&
            (!Files.exists(receipt) || !java.util.Arrays.equals(proof, Files.readAllBytes(receipt)))) {
            Files.write(receipt, proof);
        }
    }
}
