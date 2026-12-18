package cn.creator.workbench.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;

import static org.junit.jupiter.api.Assertions.*;

class WorkflowFinanceTest {
    private static JsonObject run(String component, String text, int period) {
        return JsonParser.parseString(WorkflowFinance.execute(component, text, period)).getAsJsonObject();
    }

    private static String raw(String source, String symbol, String rowsJson) {
        JsonObject obj = new JsonObject();
        obj.addProperty("source", source);
        obj.addProperty("symbol", symbol);
        obj.add("rows", JsonParser.parseString(rowsJson));
        return obj.toString();
    }

    private static String sampleInput() {
        return raw("虚构样本（非真实行情）", "FRAME-DEMO", """
                [
                  {"date":"2024-01-02","close":100.50},
                  {"date":"2024-01-03","close":102},
                  {"date":"2024-01-04","close":101},
                  {"date":"2024-01-05","close":104},
                  {"date":"2024-01-06","close":103},
                  {"date":"2024-01-07","close":106}
                ]""");
    }

    private static void bad(Runnable action, String messagePart) {
        BusinessException error = assertThrows(BusinessException.class, action::run);
        assertEquals(400, error.getStatus());
        assertNotNull(error.getMessage());
        if (messagePart != null) assertTrue(error.getMessage().contains(messagePart),
                () -> "期望包含「" + messagePart + "」，实际：" + error.getMessage());
    }

    private static BigDecimal dec(JsonElement element) {
        return element.getAsBigDecimal();
    }

    @Test void inputSnapshotIsCanonicalAndDeterministic() {
        String first = WorkflowFinance.execute("market.input", sampleInput(), 5);
        String second = WorkflowFinance.execute("market.input", sampleInput(), 0);
        assertEquals(first, second);
        JsonObject snapshot = JsonParser.parseString(first).getAsJsonObject();
        assertEquals("market.input", snapshot.get("componentId").getAsString());
        assertEquals(1, snapshot.get("schemaVersion").getAsInt());
        assertEquals("虚构样本（非真实行情）", snapshot.get("source").getAsString());
        assertEquals("FRAME-DEMO", snapshot.get("symbol").getAsString());
        assertEquals(6, snapshot.getAsJsonArray("rows").size());
        assertEquals(0, new BigDecimal("100.5").compareTo(dec(snapshot.getAsJsonArray("rows").get(0).getAsJsonObject().get("close"))));
        JsonObject range = snapshot.getAsJsonObject("range");
        assertEquals("2024-01-02", range.get("startDate").getAsString());
        assertEquals("2024-01-07", range.get("endDate").getAsString());
        assertEquals(6, range.get("count").getAsInt());
        assertTrue(snapshot.get("snapshotSha256").getAsString().matches("[0-9a-f]{64}"));
        assertTrue(snapshot.get("notice").getAsString().contains("离线"));
    }

    @Test void rejectsIllegalStructureAndCredentials() {
        bad(() -> WorkflowFinance.execute("market.input", "", 5), "不能为空");
        bad(() -> WorkflowFinance.execute("market.input", "not json", 5), "JSON");
        bad(() -> WorkflowFinance.execute("market.input", null, 5), "不能为空");
        bad(() -> WorkflowFinance.execute("market.input", "[]", 5), "对象");
        bad(() -> WorkflowFinance.execute("market.input", raw("", "X", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "source");
        bad(() -> WorkflowFinance.execute("market.input", raw("虚构", "", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "symbol");
        bad(() -> WorkflowFinance.execute("market.input", "{\"source\":\"虚构\",\"symbol\":\"X\",\"rows\":[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}],\"apiKey\":\"x\"}", 5), "凭据");
        bad(() -> WorkflowFinance.execute("market.input", raw("sk-1234567890abcdef", "X", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "凭据");
        bad(() -> WorkflowFinance.execute("market.input", raw("Bearer abcdef", "X", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "凭据");
        bad(() -> WorkflowFinance.execute("market.input", raw("https://user:pass@example.com", "X", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "凭据");
        bad(() -> WorkflowFinance.execute("market.input", raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":1,\"token\":\"x\"},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), "凭据");
        bad(() -> WorkflowFinance.execute("market.input", raw("虚构", "X", "not-array"), 5), "数组");
        bad(() -> WorkflowFinance.execute("unknown", sampleInput(), 5), "不支持");
    }

    @Test void rejectsInvalidDatesOrderingAndDuplicates() {
        String[] invalidDates = {"2024-02-30", "2023-02-29", "2024-13-01", "2024-1-01", "0000-01-01", "2024/01/01"};
        for (String date : invalidDates) {
            String text = raw("虚构", "X", "[{\"date\":\"" + date + "\",\"close\":1},{\"date\":\"2024-12-31\",\"close\":2}]");
            bad(() -> WorkflowFinance.execute("market.input", text, 5), "真实日期");
        }
        String reversed = raw("虚构", "X", "[{\"date\":\"2024-01-02\",\"close\":1},{\"date\":\"2024-01-01\",\"close\":2}]");
        bad(() -> WorkflowFinance.execute("market.input", reversed, 5), "晚于前一条");
        String duplicate = raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":1},{\"date\":\"2024-01-01\",\"close\":2}]");
        bad(() -> WorkflowFinance.execute("market.input", duplicate, 5), "晚于前一条");
        String leap = raw("虚构", "X", "[{\"date\":\"2024-02-28\",\"close\":1},{\"date\":\"2024-02-29\",\"close\":2}]");
        assertEquals(2, run("market.input", leap, 5).getAsJsonArray("rows").size());
        String trailing = sampleInput() + " trailing";
        bad(() -> WorkflowFinance.execute("market.input", trailing, 5), "JSON");
    }

    @Test void rejectsAbnormalPricesAndRowCountLimits() {
        for (String close : new String[]{"0", "-1", "1e16", "\"100\"", "true", "null"}) {
            String text = raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":" + close + "},{\"date\":\"2024-01-02\",\"close\":2}]");
            bad(() -> WorkflowFinance.execute("market.input", text, 5), close.equals("0") || close.equals("-1") || close.equals("1e16") ? "有限正数" : "数值");
        }
        bad(() -> WorkflowFinance.execute("market.input", raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":NaN},{\"date\":\"2024-01-02\",\"close\":2}]"), 5), null);
        String one = raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":1}]");
        bad(() -> WorkflowFinance.execute("market.input", one, 5), "2–365");
        StringBuilder rows = new StringBuilder("[");
        LocalDate start = LocalDate.of(2024, 1, 1);
        for (int i = 0; i < 365; i++) {
            if (i > 0) rows.append(',');
            rows.append("{\"date\":\"").append(start.plusDays(i)).append("\",\"close\":").append(10 + (i % 7)).append('}');
        }
        rows.append(']');
        assertEquals(365, run("market.input", raw("虚构", "X", rows.toString()), 5).getAsJsonArray("rows").size());
        rows.insert(rows.length() - 1, ",{\"date\":\"2025-01-01\",\"close\":10}");
        bad(() -> WorkflowFinance.execute("market.input", raw("虚构", "X", rows.toString()), 5), "2–365");
    }

    @Test void indicatorsComputeWithBigDecimalPrecision() {
        JsonObject input = run("market.input", sampleInput(), 5);
        JsonObject indicators = run("market.indicators", input.toString(), 3);
        assertEquals("market.indicators", indicators.get("componentId").getAsString());
        assertEquals(3, indicators.get("period").getAsInt());
        assertEquals(input.get("snapshotSha256").getAsString(), indicators.get("inputSha256").getAsString());
        assertTrue(indicators.getAsJsonObject("method").get("rounding").getAsString().contains("BigDecimal"));
        assertTrue(indicators.get("snapshotSha256").getAsString().matches("[0-9a-f]{64}"));

        JsonArray rows = indicators.getAsJsonArray("rows");
        assertTrue(rows.get(0).getAsJsonObject().get("changePct").isJsonNull());
        assertTrue(rows.get(1).getAsJsonObject().get("ma").isJsonNull());
        assertTrue(rows.get(0).getAsJsonObject().get("ma").isJsonNull());
        assertDecimal("1.492537", rows.get(1).getAsJsonObject().get("changePct"));
        assertDecimal("-0.980392", rows.get(2).getAsJsonObject().get("changePct"));
        assertDecimal("2.970297", rows.get(3).getAsJsonObject().get("changePct"));
        assertDecimal("-0.961538", rows.get(4).getAsJsonObject().get("changePct"));
        assertDecimal("2.912621", rows.get(5).getAsJsonObject().get("changePct"));
        assertDecimal("101.166667", rows.get(2).getAsJsonObject().get("ma"));
        assertDecimal("102.333333", rows.get(3).getAsJsonObject().get("ma"));
        assertDecimal("102.666667", rows.get(4).getAsJsonObject().get("ma"));
        assertDecimal("104.333333", rows.get(5).getAsJsonObject().get("ma"));

        JsonObject summary = indicators.getAsJsonObject("summary");
        assertDecimal("5.472637", summary.get("intervalChangePct"));
        assertDecimal("1.863477", summary.get("volatilityPct"));
        assertDecimal("5.5", summary.get("intervalChangeAbs"));
        assertDecimal("100.5", summary.get("firstClose"));
        assertDecimal("106", summary.get("lastClose"));
        assertTrue(summary.get("maReady").getAsBoolean());
        assertDecimal("104.333333", summary.get("maLatest"));
        assertEquals(4, summary.get("maSampleCount").getAsInt());

        String again = WorkflowFinance.execute("market.indicators", input.toString(), 3);
        assertEquals(WorkflowFinance.execute("market.indicators", input.toString(), 3), again);
        bad(() -> WorkflowFinance.execute("market.indicators", input.toString(), 1), "周期");
        bad(() -> WorkflowFinance.execute("market.indicators", input.toString(), 61), "周期");
    }

    @Test void sampleShortageKeepsMovingAverageNull() {
        String text = raw("虚构", "X", "[{\"date\":\"2024-01-01\",\"close\":10},{\"date\":\"2024-01-02\",\"close\":11},{\"date\":\"2024-01-03\",\"close\":12.5}]");
        JsonObject indicators = run("market.indicators", text, 5);
        JsonArray rows = indicators.getAsJsonArray("rows");
        for (JsonElement row : rows) {
            assertTrue(row.getAsJsonObject().get("ma").isJsonNull());
        }
        JsonObject summary = indicators.getAsJsonObject("summary");
        assertFalse(summary.get("maReady").getAsBoolean());
        assertTrue(summary.get("maLatest").isJsonNull());
        assertEquals(0, summary.get("maSampleCount").getAsInt());
        assertDecimal("25", summary.get("intervalChangePct"));
        assertTrue(indicators.getAsJsonArray("limitations").toString().contains("未补值"));
        JsonObject chart = run("market.chart", indicators.toString(), 5);
        JsonObject maSeries = chart.getAsJsonArray("series").get(1).getAsJsonObject();
        assertEquals("ma", maSeries.get("key").getAsString());
        for (JsonElement point : maSeries.getAsJsonArray("points")) {
            assertTrue(point.getAsJsonObject().get("value").isJsonNull());
        }
        assertFalse(chart.getAsJsonObject("redraw").get("hasMovingAverage").getAsBoolean());
    }

    @Test void savedSnapshotsAreHashChecked() {
        JsonObject input = run("market.input", sampleInput(), 5);
        String saved = input.toString();
        bad(() -> WorkflowFinance.execute("market.indicators", saved.replace("虚构样本（非真实行情）", "被改写来源"), 5), "哈希");
        String tamperedClose = saved.replace("\"close\":100.5", "\"close\":100.6");
        bad(() -> WorkflowFinance.execute("market.indicators", tamperedClose, 5), "哈希");
        JsonObject indicators = run("market.indicators", saved, 5);
        bad(() -> WorkflowFinance.execute("market.chart", indicators.toString().replace("\"source\":\"虚构样本（非真实行情）\"", "\"source\":\"被改写来源\""), 5), "哈希");
        bad(() -> WorkflowFinance.execute("market.chart", saved, 5), "market.indicators");
        bad(() -> WorkflowFinance.execute("market.chart", indicators.toString().replace("\"close\":100.5", "\"close\":101.5"), 5), "不一致");
    }

    @Test void chartReferencesIndicatorsAndIsNotAFinalVideo() {
        JsonObject input = run("market.input", sampleInput(), 5);
        JsonObject indicators = run("market.indicators", input.toString(), 3);
        JsonObject chart = run("market.chart", indicators.toString(), 3);
        assertEquals("market.chart", chart.get("componentId").getAsString());
        assertEquals("LINE_CHART", chart.get("kind").getAsString());
        assertEquals(indicators.get("snapshotSha256").getAsString(), chart.get("inputSha256").getAsString());
        assertEquals(indicators.get("inputSha256").getAsString(), chart.get("sourceSnapshotSha256").getAsString());
        assertEquals(input.get("snapshotSha256").getAsString(), chart.get("sourceSnapshotSha256").getAsString());
        assertEquals(3, chart.get("period").getAsInt());
        assertTrue(chart.get("snapshotSha256").getAsString().matches("[0-9a-f]{64}"));
        assertTrue(chart.get("notice").getAsString().contains("非成片"));

        JsonArray categories = chart.getAsJsonArray("categories");
        assertEquals(6, categories.size());
        assertEquals("2024-01-02", categories.get(0).getAsString());
        assertEquals("2024-01-07", categories.get(5).getAsString());
        JsonArray series = chart.getAsJsonArray("series");
        assertEquals(3, series.size());
        assertEquals("close", series.get(0).getAsJsonObject().get("key").getAsString());
        assertEquals("ma", series.get(1).getAsJsonObject().get("key").getAsString());
        assertEquals("changePct", series.get(2).getAsJsonObject().get("key").getAsString());
        assertEquals(6, series.get(0).getAsJsonObject().getAsJsonArray("points").size());
        assertTrue(series.get(1).getAsJsonObject().getAsJsonArray("points").get(0).getAsJsonObject().get("value").isJsonNull());
        assertDecimal("104.333333", series.get(1).getAsJsonObject().getAsJsonArray("points").get(5).getAsJsonObject().get("value"));
        JsonObject summary = chart.getAsJsonObject("summary");
        assertDecimal("5.472637", summary.get("intervalChangePct"));
        assertDecimal("104.333333", summary.get("maLatest"));
        assertEquals(6, chart.getAsJsonObject("redraw").get("pointCount").getAsInt());
    }

    private static void assertDecimal(String expected, JsonElement actual) {
        assertFalse(actual == null || actual.isJsonNull());
        assertEquals(0, new BigDecimal(expected).compareTo(actual.getAsBigDecimal()),
                () -> "期望 " + expected + "，实际 " + actual);
    }
}
