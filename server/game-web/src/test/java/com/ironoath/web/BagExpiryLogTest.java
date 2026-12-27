package com.ironoath.web;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.dto.generated.ItemUseReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.service.BagAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@ActiveProfiles("test")
class BagExpiryLogTest {
    @Autowired private PlayerInitService playerInitService;
    @Autowired private BagAppService bagAppService;
    @Autowired private PlayerRepository players;
    @Autowired private InventoryRepository inventories;
    @Autowired private ConfigRegistry configs;

    private static String requestId() {
        return "req-" + UUID.randomUUID();
    }

    @Test
    void normalPeaceLogsActiveClosure() {
        assertThat(players).isInstanceOf(InMemoryPlayerStore.class);
        assertThat(inventories).isInstanceOf(InMemoryInventoryStore.class);
        String player = playerInitService.init(new PlayerInitReq(requestId(), "dev-" + UUID.randomUUID(),
                "闭城日志验证", 1_700_000_000_000L, "")).playerId();
        String closure = "item_buff_closed_8h";
        String peace = "item_buff_peace_24h";
        Inventory bag = Inventory.empty((int) configs.longParam("BAG_INITIAL_CAPACITY"));
        for (String item : List.of(closure, peace)) {
            assertThat(bag.add(item, 1L, configs.get(ItemCfg.class, item).stackMax())).isEqualTo(1L);
        }
        assertThat(inventories.insertIfAbsent(player, bag)).isTrue();
        Logger logger = (Logger) LoggerFactory.getLogger(BagAppService.class);
        Level originalLevel = logger.getLevel();
        var events = new ListAppender<ILoggingEvent>();
        events.start();
        logger.addAppender(events);
        logger.setLevel(Level.INFO);
        try {
            var first = bagAppService.useItem(player, new ItemUseReq(requestId(), closure, 1L, null));
            var afterClose = players.findByPlayerId(player).orElseThrow().pvp();
            long untilClose = first.serverNow() + 8L * 3_600_000;
            assertThat(afterClose.closedUntil()).isEqualTo(untilClose);
            assertThat(afterClose.peaceUntil()).isEqualTo(untilClose);
            var second = bagAppService.useItem(player, new ItemUseReq(requestId(), peace, 1L, null));
            var stored = players.findByPlayerId(player).orElseThrow().pvp();
            assertThat(second.serverNow()).isLessThan(untilClose);
            assertThat(stored.closedUntil()).isEqualTo(untilClose);
            assertThat(stored.peaceUntil()).isEqualTo(second.serverNow() + 24L * 3_600_000);
            assertThat(second.peaceUntil()).isEqualTo(stored.peaceUntil());
                var entries = events.list.stream()
                    .filter(event -> event.getLoggerName().equals(BagAppService.class.getName()))
                    .filter(event -> event.getLevel() == Level.INFO)
                    .map(ILoggingEvent::getFormattedMessage)
                    .filter(text -> text.contains("playerId=" + player + " item="))
                    .toList();
            assertThat(entries).hasSize(2);
            assertThat(entries.get(0)).contains("item=" + closure + " ",
                    "停战至=" + untilClose + " 闭城至=" + untilClose + "（");
            assertThat(entries.get(1)).contains("item=" + peace + " ", "停战至=" + stored.peaceUntil() + " ");
            assertThat(entries.get(1)).as("ordinary peace log must retain the active gather ban")
                    .contains("闭城至=" + stored.closedUntil() + "（");
        } finally {
            logger.detachAppender(events);
            logger.setLevel(originalLevel);
            events.stop();
        }
    }
}
