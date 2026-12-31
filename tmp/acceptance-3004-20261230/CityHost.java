import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Map;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.web.Application;
import com.ironoath.web.ops.TrackEventStore;
import com.ironoath.web.service.OpsAppService;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;

// stdin is read-only. Production ingestHealth advances the lazy buffer using the real clock.
public final class CityHost {
    public static void main(String[] args) throws Exception {
        try (var app = (ServletWebServerApplicationContext) SpringApplication.run(Application.class, args)) {
            var store = app.getBean(TrackEventStore.class);
            var ops = app.getBean(OpsAppService.class);
            var json = app.getBean(ObjectMapper.class);
            var name = store.getClass().getName();
            if (!name.contains("InMemoryTrackStore") || store.eventCount() != 0) throw new AssertionError(name);
            System.out.println("WEB_READY=" + app.getWebServer().getPort());
            var input = new BufferedReader(new InputStreamReader(System.in));
            for (String id; (id = input.readLine()) != null;) {
                var health = ops.ingestHealth();
                var rows = store.recentOf(id, 256);
                System.out.println("READBACK=" + json.writeValueAsString(Map.of(
                        "type", name, "health", health, "count", store.eventCount(), "rows", rows)));
            }
        }
        System.out.println("WEB_STOPPED");
    }
}
