import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.List;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.web.Application;
import com.ironoath.web.reward.PlayerBag;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.config.ConfigRegistry;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;

// One isolated in-memory JVM. No test endpoints. Only one local synthetic account is seeded.
public final class EquipHost {
    public static void main(String[] args) throws Exception {
        try (var app = (ServletWebServerApplicationContext) SpringApplication.run(Application.class, args)) {
            var cfg = app.getBean(ConfigRegistry.class);
            var store = app.getBean(InventoryRepository.class);
            var json = app.getBean(ObjectMapper.class);
            long count = cfg.longParam("BAG_INITIAL_CAPACITY");
            if (count != 100 || cfg.longParam("PERF_PAYLOAD_MAX_BYTES") != 20480) throw new AssertionError();
            System.out.println("WEB_READY=" + app.getWebServer().getPort());
            var input = new BufferedReader(new InputStreamReader(System.in));
            String id = input.readLine();
            if (id == null || id.isBlank()) return;
            if (store.findByPlayerId(id).map(b -> b.equipCount()).orElse(0) != 0) throw new AssertionError();
            var extras = app.getBean(com.ironoath.web.reward.HeroFragmentExtras.class);
            if (extras.grant(id, com.ironoath.core.reward.RewardType.HERO, "hero_sr_01", 1L,
                    System.currentTimeMillis()) != 1L) throw new AssertionError("hero");
            var cycle = List.of("eq_iron_sword", "eq_xuanwu_wall_charm", "eq_pojun_tiger_tally", "eq_wenqu_lighthorse");
            var bag = new PlayerBag(store, cfg);
            for (int i = 0; i < count; ++i) {
                if (bag.add(id, cycle.get(i % cycle.size()), 1) != 1) throw new AssertionError("bag.add");
            }
            for (;;) {
                var contents = store.findByPlayerId(id).orElseThrow().equipInstances();
                if (contents.size() != count) throw new AssertionError("inventory");
                System.out.println("INVENTORY=" + json.writeValueAsString(contents));
                if (!"read".equals(input.readLine())) break;
            }
        }
        System.out.println("WEB_STOPPED");
    }
}
