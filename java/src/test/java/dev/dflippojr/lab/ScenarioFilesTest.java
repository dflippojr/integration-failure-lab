package dev.dflippojr.lab;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.lang.reflect.RecordComponent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.junit.jupiter.api.io.TempDir;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

class ScenarioFilesTest {

    @TempDir
    Path scratch;

    private ScenarioFiles files(Path scenariosDir) {
        return new ScenarioFiles(JsonMapper.builder().build(),
                new LabProperties(scenariosDir.toString(), null, null, 0, 0, null, 0, 0, null, null, 0));
    }

    @Test
    void aScenarioWithAnEscapingIdFailsToLoad() throws IOException {
        Path scenarios = Files.createDirectories(scratch.resolve("scenarios"));
        Files.writeString(scenarios.resolve("lead4.json"),
                "{ \"id\": \"../lead4-escaped\", \"order\": 2, \"title\": \"lead4\", \"failures\": {}, \"safeguards\": {} }");
        assertThatThrownBy(() -> files(scenarios).load())
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Scenario ../lead4-escaped: id must be lowercase letters, digits and single hyphens");
    }

    @Test
    void aScenarioWithNonObjectFailuresFailsToLoadNamingTheScenario() throws IOException {
        Path scenarios = Files.createDirectories(scratch.resolve("scenarios"));
        Files.writeString(scenarios.resolve("bad-shape.json"),
                "{ \"id\": \"9-bad-shape\", \"order\": 99, \"title\": \"bad\", \"failures\": \"timeout\", \"safeguards\": {} }");
        assertThatThrownBy(() -> files(scenarios).load())
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Scenario 9-bad-shape: Unsupported failures \"timeout\"; expected an object");
    }

    @Test
    void writeRefusesNamesThatLeaveTheExportDirectory() {
        Path export = scratch.resolve("export");
        ScenarioFiles files = files(scratch);
        for (String name : new String[] {"../escaped.json", "sub/nested.json", ".."}) {
            assertThatThrownBy(() -> files.write(export, name, Map.of()))
                    .as(name)
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageStartingWith("Refusing to write " + name + " outside ");
        }
        assertThat(scratch.resolve("escaped.json")).doesNotExist();
    }

    @Test
    void writeStillWritesPlainNamesIntoTheExportDirectory() throws IOException {
        Path export = scratch.resolve("export");
        files(scratch).write(export, "1a-transient-timeout.json", Map.of("ok", true));
        assertThat(export.resolve("1a-transient-timeout.json")).exists();
    }

    // The build's rows (#217): test/build.test.js runs both tables through browserScenarios().
    private static final Path TABLES = Path.of("..", "test", "differential");

    @TestFactory
    Stream<DynamicTest> everyFileOfTheSharedTableIsRefusedByItsRule() {
        List<Map<String, Object>> rows = JsonMapper.shared().readValue(TABLES.resolve("file-refusals.json").toFile(), new TypeReference<>() {
        });
        return rows.stream().map(row -> DynamicTest.dynamicTest((String) row.get("name"), () -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> file = (Map<String, Object>) row.get("file");
            assertThat(ruleRefusing(file)).isEqualTo(row.get("refused"));
        }));
    }

    @Test
    void eachFieldAcceptsExactlyTheJsonTypesTheSharedTableLists() {
        FieldTypes table = JsonMapper.shared().readValue(TABLES.resolve("file-field-types.json").toFile(), FieldTypes.class);
        assertThat(table.accepts().keySet()).as("every field this runner reads has a row")
                .containsExactlyInAnyOrderElementsOf(Stream.of(Scenario.class.getRecordComponents()).map(RecordComponent::getName).toList());
        table.accepts().forEach((field, types) -> {
            Map<String, Object> file = new HashMap<>(Map.of("id", "zz"));
            file.remove(field);
            assertThat(ruleRefusing(file)).as(field + ": absent").isEqualTo(types.contains("absent") ? null : field);
            table.samples().forEach((type, value) -> {
                file.put(field, value);
                assertThat(ruleRefusing(file)).as(field + ": " + type).isEqualTo(types.contains(type) ? null : field);
            });
        });
    }

    record FieldTypes(Map<String, Object> samples, Map<String, List<String>> accepts) {
    }

    /** The rule that refuses this file, or null when it loads. Any other exception fails the test. */
    private static String ruleRefusing(Map<String, Object> file) {
        try {
            Scenario.fromFile(file);
            return null;
        } catch (Scenario.Refused e) {
            return e.rule();
        }
    }
}
