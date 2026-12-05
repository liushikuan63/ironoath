package com.ironoath.web.pay;

import java.util.UUID;

import org.junit.jupiter.api.AfterAll;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import com.ironoath.web.store.TestMongo;
import com.mongodb.client.MongoClients;

/** Ordinary-order fault cuts on production Mongo ports in a test-owned random database. */
class PaidOrderRecoveryMongoTest extends PaidOrderRecoveryTest {
    private static final String DATABASE = "ironoath_paid_order_recovery_"
            + UUID.randomUUID().toString().replace("-", "");

    @DynamicPropertySource
    static void mongo(DynamicPropertyRegistry properties) {
        properties.add("ironoath.storage", () -> "mongo");
        properties.add("spring.data.mongodb.uri", () -> TestMongo.uriForDatabase(DATABASE));
    }

    @AfterAll
    static void closeOwned() {
        try (var client = MongoClients.create(TestMongo.uri())) {
            client.getDatabase(DATABASE).drop();
        }
    }
}
