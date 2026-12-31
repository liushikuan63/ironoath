package com.ironoath.web.store.mongo;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.bson.Document;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.convert.MappingMongoConverter;
import org.springframework.data.mongodb.core.convert.NoOpDbRefResolver;
import org.springframework.data.mongodb.core.mapping.MongoMappingContext;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.social.Alliance;
import com.ironoath.web.social.SocialRulesAssembler;

class AllianceMemberDeltaTest {
    private static Alliance.Rules rules;

    @BeforeAll
    static void loadRules() {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path configDir = dir.resolve("contract/config");
            if (Files.isDirectory(configDir)) {
                rules = new SocialRulesAssembler(ConfigRegistry.loadFromDirectory(configDir)).allianceRules();
                return;
            }
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }

    @Test
    void snapshotAndUpdateKeepMemberHistoryAcrossMongoMappingAndLegacyReads() {
        Alliance alliance = Alliance.create("A1", "联盟", "TAG", "leader", rules.createCostGold(), rules);
        alliance.join("mate");
        alliance.join("P.2");
        long cursor = alliance.version();
        alliance.leave("P.2");
        AllianceDocument saved = AllianceDocument.fromDomain(alliance);
        assertThat(saved.toUpdate().getUpdateObject().get("$set", Document.class).get("memberHistory"))
                .isEqualTo(alliance.memberHistory());
        assertThat(saved.toUpdateWithMembershipEpochs().getUpdateObject().get("$set", Document.class)
                .get("memberHistory")).isEqualTo(alliance.memberHistory());

        var converter = new MappingMongoConverter(NoOpDbRefResolver.INSTANCE, new MongoMappingContext());
        converter.afterPropertiesSet();
        Document bson = new Document();
        converter.write(saved, bson);
        Alliance restored = converter.read(AllianceDocument.class, bson).toDomain(rules);
        assertThat(restored.memberDiff(cursor)).isEqualTo(new Alliance.MemberDiff(List.of(), List.of("P.2")));
        bson.remove("memberHistory");
        Alliance legacy = converter.read(AllianceDocument.class, bson).toDomain(rules);
        assertThat(legacy.memberDiff(cursor).changed()).containsExactly("leader", "mate");
        long baseline = legacy.version();
        legacy.join("next");
        assertThat(legacy.copy().memberDiff(baseline).changed()).containsExactly("next");
        assertThat(legacy.copy().memberDiff(Long.MAX_VALUE).changed()).isEqualTo(legacy.memberIds());
    }

    @Test
    void boundedHistoryFallsBackForExpiredCursorsOnly() {
        Alliance alliance = Alliance.create("A1", "联盟", "TAG", "leader", rules.createCostGold(), rules);
        long initial = alliance.version();
        for (int i = 0; i < 300; i++) {
            String id = "member-" + i;
            alliance.join(id);
            alliance.leave(id);
        }
        assertThat(alliance.memberHistory().changes()).hasSize(256);
        assertThat(alliance.memberDiff(initial)).isEqualTo(new Alliance.MemberDiff(List.of("leader"), List.of()));
        Alliance copy = alliance.copy();
        copy.join("member-299");
        assertThat(copy.memberDiff(alliance.version()).changed()).containsExactly("member-299");
        assertThat(alliance.memberDiff(alliance.version() - 1).removed()).containsExactly("member-299");
    }
}
