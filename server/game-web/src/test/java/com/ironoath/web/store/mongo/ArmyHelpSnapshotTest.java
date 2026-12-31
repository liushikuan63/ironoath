package com.ironoath.web.store.mongo;

import com.ironoath.core.army.ArmyState;
import com.mongodb.client.result.UpdateResult;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.convert.MappingMongoConverter;
import org.springframework.data.mongodb.core.convert.NoOpDbRefResolver;
import org.springframework.data.mongodb.core.mapping.MongoMappingContext;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.UpdateDefinition;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

class ArmyHelpSnapshotTest {
    @Test
    void batchQueryReadsTheRequestedIdsOnceAndOmitsAbsentArmies() {
        var mongo = mock(MongoTemplate.class);
        var store = new MongoArmyStore(mongo);
        assertThat(store.findByPlayerIds(Set.of())).isEmpty();
        verifyNoInteractions(mongo);
        var army = new ArmyState();
        army.bindRepositoryVersion(5L);
        army.train("unit", 2L, 40L, 0L, 1, 100L, 100L, 1_000L);
        when(mongo.find(any(Query.class), eq(ArmyDocument.class), eq(ArmyDocument.COLLECTION)))
                .thenReturn(List.of(ArmyDocument.fromDomain("owner", 6L, army)));
        var result = store.findByPlayerIds(Set.of("owner", "missing"));
        assertThat(result).containsOnlyKeys("owner");
        assertThat(result.get("owner").snapshot()).isEqualTo(army.snapshot());
        var query = org.mockito.ArgumentCaptor.forClass(Query.class);
        verify(mongo).find(query.capture(), eq(ArmyDocument.class), eq(ArmyDocument.COLLECTION));
        verifyNoMoreInteractions(mongo);
        var filter = query.getValue().getQueryObject().get("_id", Document.class);
        assertThat(filter.get("$in")).asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories
                .collection(String.class)).containsExactlyInAnyOrder("owner", "missing");
    }

    @Test
    void batchReadAndSavePreserveZeroAndAbsentTrainingVersions() {
        var converter = new MappingMongoConverter(NoOpDbRefResolver.INSTANCE, new MongoMappingContext());
        converter.afterPropertiesSet();
        var army = new ArmyState();
        army.bindRepositoryVersion(0L);
        army.train("unit", 2L, 40L, 0L, 1, 100L, 100L, 1_000L);
        var first = new Document();
        var legacy = new Document();
        converter.write(ArmyDocument.fromDomain("first", 1L, army), first);
        converter.write(ArmyDocument.fromDomain("legacy", 1L, army), legacy);
        assertThat(legacy.getList("queue", Document.class).get(0).remove("startVersion")).isEqualTo(0L);

        var mongo = mock(MongoTemplate.class);
        var store = new MongoArmyStore(mongo);
        when(mongo.find(any(Query.class), eq(ArmyDocument.class), eq(ArmyDocument.COLLECTION)))
                .thenReturn(List.of(converter.read(ArmyDocument.class, first),
                        converter.read(ArmyDocument.class, legacy)));
        when(mongo.updateFirst(any(Query.class), any(UpdateDefinition.class),
                eq(ArmyDocument.class), eq(ArmyDocument.COLLECTION))).thenAnswer(call -> {
            var filter = call.<Query>getArgument(0).getQueryObject();
            var update = call.<UpdateDefinition>getArgument(1).getUpdateObject();
            assertThat(filter.getLong("version")).isEqualTo(1L);
            assertThat(update.get("$inc", Document.class).getLong("version")).isOne();
            Document saved = "first".equals(filter.getString("_id")) ? first : legacy;
            saved.put("queue", converter.convertToMongoType(update.get("$set", Document.class).get("queue")));
            saved.put("version", 2L);
            return UpdateResult.acknowledged(1L, 1L, null);
        });

        var batch = store.findByPlayerIds(Set.of("first", "legacy", "missing"));
        assertThat(batch).containsOnlyKeys("first", "legacy");
        batch.forEach((id, state) -> {
            assertThat(state.speedUp("unit", 2L, 2_000L)).isEqualTo(2L);
            assertThat(store.save(id, state, 1L)).isEqualTo(2L);
            state.requireRepositoryVersion(2L);
        });
        var restored = converter.read(ArmyDocument.class, first).toDomain().queue().get("unit");
        var restoredLegacy = converter.read(ArmyDocument.class, legacy).toDomain().queue().get("unit");
        assertThat(restored.startVersion()).isZero();
        assertThat(restoredLegacy.startVersion()).isNull();
        assertThat(restored.finishAt()).isEqualTo(79_000L);
        assertThat(restoredLegacy.finishAt()).isEqualTo(restored.finishAt());
    }

    @Test
    void trainingVersionSurvivesSpeedUpAndOldDocumentsStayReadable() {
        var converter = new MappingMongoConverter(NoOpDbRefResolver.INSTANCE, new MongoMappingContext());
        converter.afterPropertiesSet();
        var army = new ArmyState();
        army.bindRepositoryVersion(9L);
        army.train("unit", 2L, 40L, 0L, 1, 100L, 100L, 1_000L);
        army.speedUp("unit", 2L, 2_000L);
        army.admitWounded(Map.of("unit", 4L), 4L);
        army.startTreatment(10L, Map.of(), 1_000L);
        var document = new Document();
        converter.write(ArmyDocument.fromDomain("p", 14L, army), document);
        var restored = converter.read(ArmyDocument.class, document).toDomain();
        assertThat(restored.snapshot()).isEqualTo(army.snapshot());
        assertThat(restored.queue().get("unit").startVersion()).isEqualTo(9L);
        document.getList("queue", Document.class).get(0).remove("startVersion");
        var legacy = converter.read(ArmyDocument.class, document).toDomain();
        assertThat(legacy.queue().get("unit").startVersion()).isNull();
        assertThat(legacy.queue().get("unit").finishAt()).isEqualTo(79_000L);
        assertThat(legacy.treatmentId()).isEqualTo(restored.treatmentId());
        legacy.collectTreated(11_000L);
        assertThat(legacy.collectedTreatmentId()).isEqualTo(restored.treatmentId());
        assertThat(ArmyState.fromSnapshot(legacy.snapshot()).collectedTreatmentId()).isNull();
    }
}
