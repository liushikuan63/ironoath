package com.ironoath.codegen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

/** TS 属性可省略与值可为 null 分开验证，避免改变未标记协议和 Java DTO。 */
class ProtoOptionalFieldTest {
    private static final String SOURCE = "optional.schema.json";

    private static ObjectNode schema() {
        ObjectNode root = new ObjectMapper().createObjectNode();
        root.put("x-java-package", "com.ironoath.example").put("x-ts-module", "Example");
        ObjectNode request = root.putObject("$defs").putObject("Claim");
        request.putArray("required").add("questId");
        ObjectNode fields = request.putObject("properties");
        fields.putObject("questId").put("type", "string");
        fields.putObject("heroChoice").putArray("type").add("string").add("null");
        return root;
    }

    private static ObjectNode field(ObjectNode root, String name) {
        return (ObjectNode) root.at("/$defs/Claim/properties/" + name);
    }

    private static String emit(ObjectNode root) {
        return TsProtoEmitter.emit(ProtoSchema.parse(SOURCE, root)).get(0).content();
    }

    @Test
    void onlyMarkedPropertyMayBeOmittedAndJavaStaysUnchanged() {
        ObjectNode root = schema();
        var javaBefore = JavaProtoEmitter.emit(ProtoSchema.parse(SOURCE, root));
        assertThat(emit(root)).contains("heroChoice: string | null");
        field(root, "heroChoice").put("x-ts-optional", false);
        assertThat(emit(root)).contains("heroChoice: string | null");
        field(root, "heroChoice").put("x-ts-optional", true);
        assertThat(emit(root)).contains("questId: string", "heroChoice?: string | null");
        assertThat(JavaProtoEmitter.emit(ProtoSchema.parse(SOURCE, root))).isEqualTo(javaBefore);
    }

    @Test
    void requiredCannotBeMarkedOptional() {
        ObjectNode root = schema();
        field(root, "questId").put("x-ts-optional", true);
        assertThatThrownBy(() -> emit(root)).isInstanceOf(CodeGenException.class)
                .hasMessageContaining(SOURCE).hasMessageContaining("Claim.questId").hasMessageContaining("x-ts-optional");
    }

    @Test
    void rejectsNonBooleanMarker() {
        ObjectNode root = schema();
        field(root, "heroChoice").put("x-ts-optional", "true");
        assertThatThrownBy(() -> emit(root)).isInstanceOf(CodeGenException.class)
                .hasMessageContaining(SOURCE).hasMessageContaining("Claim.heroChoice").hasMessageContaining("x-ts-optional");
    }
}
