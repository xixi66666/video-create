package cn.creator.workbench.service;

import com.google.gson.*;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.ResolverStyle;
import java.util.*;
import java.util.regex.Pattern;

/**
 * 财经工作流组件的离线计算：行情快照校验、指标计算与可重绘图表数据。
 *
 * <p>三个组件严格按工作流有向无环图串行：</p>
 * <ul>
 *   <li>{@code market.input}：校验用户提交的原始行情 JSON，输出带数据范围与快照哈希的规范文本；</li>
 *   <li>{@code market.indicators}：读取已保存行情快照，以确定性 {@link BigDecimal} 计算日涨跌幅、
 *       区间涨跌幅与移动均线；样本不足时对应均线留空，不补值、不外推；</li>
 *   <li>{@code market.chart}：核验指标快照哈希与计算结果后，输出供 Canvas 逐点重绘的图表数据，
 *       它不是成片，也不替代 N24 制作稿。</li>
 * </ul>
 *
 * <p>所有失败均抛出 {@link BusinessException} 400，消息直接面向操作者，不回显疑似凭据。
 * 本类不联网、不调用付费接口、不写数据库；持久化由工作流命令事务负责。</p>
 */
public final class WorkflowFinance {
    public static final String INPUT = "market.input";
    public static final String INDICATORS = "market.indicators";
    public static final String CHART = "market.chart";

    private static final int SCHEMA_VERSION = 1;
    private static final int MIN_ROWS = 2;
    private static final int MAX_ROWS = 365;
    private static final int MIN_PERIOD = 2;
    private static final int MAX_PERIOD = 60;
    private static final int CALC_SCALE = 6;
    private static final int MAX_TEXT_LENGTH = 1_000_000;
    private static final BigDecimal MAX_PRICE = new BigDecimal("1000000000000000");
    private static final BigDecimal MAX_CALC = new BigDecimal("1e30");
    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

    private static final Gson JSON = new GsonBuilder()
            .setStrictness(Strictness.STRICT)
            .disableHtmlEscaping()
            .serializeNulls()
            .setPrettyPrinting()
            .create();
    private static final Gson COMPACT = new GsonBuilder()
            .setStrictness(Strictness.STRICT)
            .disableHtmlEscaping()
            .serializeNulls()
            .create();

    private static final Pattern DATE_PATTERN = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final DateTimeFormatter DATE_FORMAT = DateTimeFormatter.ofPattern("uuuu-MM-dd")
            .withResolverStyle(ResolverStyle.STRICT);
    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern SENSITIVE_KEY = Pattern.compile(
            "(?i)(api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization|auth|credential|cookie|session[_-]?id)");
    private static final Pattern SENSITIVE_VALUE = Pattern.compile(
            "(?i)(?:api[_-]?key|access[_-]?token|secret|password|passwd|authorization|bearer|credential|密码|口令|密钥|令牌|凭据)\\s*[:=：]"
                    + "|\\bsk-[A-Za-z0-9_-]{10,}\\b"
                    + "|\\bBearer\\s+\\S+"
                    + "|\\bgh[pousr]_[A-Za-z0-9]{20,}\\b"
                    + "|\\bAKIA[0-9A-Z]{16}\\b"
                    + "|://[^/\\s@]+:[^/\\s@]+@");

    private static final Set<String> RAW_INPUT_KEYS = Set.of("source", "symbol", "rows");
    private static final Set<String> INPUT_SNAPSHOT_KEYS = Set.of(
            "componentId", "schemaVersion", "source", "symbol", "range", "rows", "snapshotSha256", "notice");
    private static final Set<String> INDICATOR_KEYS = Set.of(
            "componentId", "schemaVersion", "source", "symbol", "range", "inputSha256", "period", "method", "rows",
            "summary", "limitations", "snapshotSha256", "notice");
    private static final Set<String> ROW_KEYS = Set.of("date", "close");
    private static final Set<String> INDICATOR_ROW_KEYS = Set.of("date", "close", "changePct", "ma");
    private static final Set<String> RANGE_KEYS = Set.of("startDate", "endDate", "count");
    private static final Set<String> CHART_KEYS = Set.of(
            "componentId", "schemaVersion", "kind", "source", "symbol", "range", "inputSha256",
            "sourceSnapshotSha256", "period", "categories", "series", "summary", "redraw", "notice",
            "snapshotSha256");

    private WorkflowFinance() {}

    /**
     * 按组件编号执行离线财经计算。
     *
     * @param componentId market.input / market.indicators / market.chart
     * @param text 输入文本：用户原始行情、已保存行情快照或已保存指标快照
     * @param period 指标周期，仅 market.indicators 使用，须为 2–60
     * @return 规范 JSON 文本
     */
    public static String execute(String componentId, String text, int period) {
        if (componentId == null) throw bad("缺少财经组件编号");
        return switch (componentId) {
            case INPUT -> input(text);
            case INDICATORS -> indicators(text, period);
            case CHART -> chart(text);
            default -> throw bad("不支持的财经组件：" + componentId);
        };
    }

    private static String input(String text) {
        MarketInput input = readRawInput(parseJson(text));
        String hash = hashJson(inputCore(input));
        JsonObject out = new JsonObject();
        out.addProperty("componentId", INPUT);
        out.addProperty("schemaVersion", SCHEMA_VERSION);
        out.addProperty("source", input.source);
        out.addProperty("symbol", input.symbol);
        out.add("range", rangeJson(input.rows));
        out.add("rows", rowsJson(input.rows));
        out.addProperty("snapshotSha256", hash);
        out.addProperty("notice", "用户提供的离线行情快照；不联网、不调用付费接口，也不代表真实行情。");
        return JSON.toJson(out);
    }

    private static String indicators(String text, int period) {
        if (period < MIN_PERIOD || period > MAX_PERIOD) {
            throw bad("指标周期 period 须为 " + MIN_PERIOD + "–" + MAX_PERIOD + " 的整数");
        }
        SavedInput saved = readInputForIndicators(text);
        MarketInput input = saved.input;
        String inputHash = hashJson(inputCore(input));
        List<IndicatorRow> rows = computeIndicatorRows(input.rows, period);
        int maCount = (int) rows.stream().filter(row -> row.ma != null).count();
        JsonObject summary = summaryJson(input.rows, rows, period, maCount);
        List<String> limitations = new ArrayList<>();
        limitations.add("仅基于已保存的离线行情快照计算，不联网复核真实行情，也不构成投资建议。");
        if (maCount == 0) {
            limitations.add("样本 " + input.rows.size() + " 条少于 MA(" + period + ") 所需 " + period
                    + " 条，均线记为 null，未补值或外推。");
        } else {
            limitations.add("MA(" + period + ") 从第 " + period + " 条记录开始给出，此前为 null；样本不足时不补值。");
        }

        JsonObject out = new JsonObject();
        out.addProperty("componentId", INDICATORS);
        out.addProperty("schemaVersion", SCHEMA_VERSION);
        out.addProperty("source", input.source);
        out.addProperty("symbol", input.symbol);
        out.add("range", rangeJson(input.rows));
        out.addProperty("inputSha256", inputHash);
        out.addProperty("period", period);
        out.add("method", methodJson());
        out.add("rows", indicatorRowsJson(rows));
        out.add("summary", summary);
        JsonArray limits = new JsonArray();
        limitations.forEach(limits::add);
        out.add("limitations", limits);
        out.addProperty("snapshotSha256", hashJson(indicatorsCore(input.source, input.symbol, period, inputHash, rows)));
        out.addProperty("notice", "离线指标结果；计算口径写入 method，样本不足时对应值为 null，不伪造数据。");
        return JSON.toJson(out);
    }

    private static String chart(String text) {
        ParsedIndicators parsed = readIndicatorsForChart(text);
        int maCount = (int) parsed.rows.stream().filter(row -> row.ma != null).count();
        JsonObject summary = summaryJson(
                parsed.rows.stream().map(row -> new MarketRow(row.date, row.close)).toList(),
                parsed.rows, parsed.period, maCount);

        JsonArray categories = new JsonArray();
        JsonObject closeSeries = series("close", "收盘价", "价格");
        JsonObject maSeries = series("ma", "MA(" + parsed.period + ")", "价格");
        JsonObject changeSeries = series("changePct", "日涨跌幅", "%");
        JsonArray closePoints = new JsonArray();
        JsonArray maPoints = new JsonArray();
        JsonArray changePoints = new JsonArray();
        for (IndicatorRow row : parsed.rows) {
            categories.add(row.date);
            closePoints.add(point(row.date, row.close));
            maPoints.add(point(row.date, row.ma));
            changePoints.add(point(row.date, row.changePct));
        }
        closeSeries.add("points", closePoints);
        maSeries.add("points", maPoints);
        changeSeries.add("points", changePoints);
        JsonArray series = new JsonArray();
        series.add(closeSeries);
        series.add(maSeries);
        series.add(changeSeries);

        JsonObject redraw = new JsonObject();
        redraw.addProperty("pointCount", parsed.rows.size());
        redraw.addProperty("hasMovingAverage", maCount > 0);
        redraw.addProperty("durationHintMs", Math.min(6000, Math.max(2400, parsed.rows.size() * 140)));

        JsonObject out = new JsonObject();
        out.addProperty("componentId", CHART);
        out.addProperty("schemaVersion", SCHEMA_VERSION);
        out.addProperty("kind", "LINE_CHART");
        out.addProperty("source", parsed.source);
        out.addProperty("symbol", parsed.symbol);
        out.add("range", rangeJson(parsed.rows.stream().map(row -> new MarketRow(row.date, row.close)).toList()));
        out.addProperty("inputSha256", parsed.snapshotSha256);
        out.addProperty("sourceSnapshotSha256", parsed.inputSha256);
        out.addProperty("period", parsed.period);
        out.add("categories", categories);
        out.add("series", series);
        out.add("summary", summary);
        out.add("redraw", redraw);
        out.addProperty("notice", "可重绘图表数据（非成片）；仅用于动态图表预览或显式录制素材，不自动剪辑，也不替代 N24 制作稿。");
        out.addProperty("snapshotSha256", hashJson(chartCore(parsed, categories, series)));
        return JSON.toJson(out);
    }

    private static JsonObject series(String key, String label, String unit) {
        JsonObject series = new JsonObject();
        series.addProperty("key", key);
        series.addProperty("label", label);
        series.addProperty("unit", unit);
        return series;
    }

    private static JsonObject point(String date, BigDecimal value) {
        JsonObject point = new JsonObject();
        point.addProperty("date", date);
        if (value == null) point.add("value", JsonNull.INSTANCE);
        else point.addProperty("value", canonical(value));
        return point;
    }

    private static List<IndicatorRow> computeIndicatorRows(List<MarketRow> rows, int period) {
        List<IndicatorRow> result = new ArrayList<>(rows.size());
        for (int i = 0; i < rows.size(); i++) {
            MarketRow row = rows.get(i);
            BigDecimal changePct = null;
            if (i > 0) {
                BigDecimal previous = rows.get(i - 1).close;
                changePct = ratioPct(row.close.subtract(previous), previous);
            }
            BigDecimal ma = null;
            if (i >= period - 1) {
                BigDecimal sum = BigDecimal.ZERO;
                for (int j = i - period + 1; j <= i; j++) sum = sum.add(rows.get(j).close);
                ma = canonical(sum.divide(BigDecimal.valueOf(period), CALC_SCALE, RoundingMode.HALF_UP));
            }
            result.add(new IndicatorRow(row.date, row.close, changePct, ma));
        }
        return result;
    }

    private static BigDecimal ratioPct(BigDecimal diff, BigDecimal base) {
        return canonical(diff.multiply(HUNDRED).divide(base, CALC_SCALE, RoundingMode.HALF_UP));
    }

    private static JsonObject methodJson() {
        JsonObject method = new JsonObject();
        method.addProperty("priceField", "收盘价");
        method.addProperty("dailyChangePct", "日涨跌幅 = (当日收盘价 - 前一日收盘价) / 前一日收盘价 × 100；首日无前值，记为空。");
        method.addProperty("intervalChange", "区间涨跌幅 = (末日收盘价 - 首日收盘价) / 首日收盘价 × 100；区间涨跌额 = 末日收盘价 - 首日收盘价。");
        method.addProperty("movingAverage", "MA(周期) = 最近 period 个交易日收盘价的算术平均；样本不足时记为空，不补值、不外推。");
        method.addProperty("volatility", "日均波动 = 各日涨跌幅绝对值的算术平均（单位 %）；首日无涨跌幅不参与。");
        method.addProperty("rounding", "百分比与均线保留 6 位小数，四舍五入（HALF_UP）；输出十进制规范形式，计算全程使用 BigDecimal。");
        return method;
    }

    private static JsonObject summaryJson(List<MarketRow> rows, List<IndicatorRow> indicatorRows, int period, int maCount) {
        MarketRow first = rows.get(0);
        MarketRow last = rows.get(rows.size() - 1);
        JsonObject summary = new JsonObject();
        summary.addProperty("firstDate", first.date);
        summary.addProperty("lastDate", last.date);
        summary.addProperty("count", rows.size());
        summary.addProperty("firstClose", canonical(first.close));
        summary.addProperty("lastClose", canonical(last.close));
        summary.addProperty("intervalChangeAbs", canonical(last.close.subtract(first.close)));
        summary.addProperty("intervalChangePct", ratioPct(last.close.subtract(first.close), first.close));
        BigDecimal absChangeSum = BigDecimal.ZERO;
        int dailyCount = 0;
        for (IndicatorRow row : indicatorRows) {
            if (row.changePct != null) {
                absChangeSum = absChangeSum.add(row.changePct.abs());
                dailyCount++;
            }
        }
        if (dailyCount == 0) summary.add("volatilityPct", JsonNull.INSTANCE);
        else summary.addProperty("volatilityPct", canonical(absChangeSum.divide(BigDecimal.valueOf(dailyCount), CALC_SCALE, RoundingMode.HALF_UP)));
        summary.addProperty("maPeriod", period);
        summary.addProperty("maReady", maCount > 0);
        BigDecimal maLatest = indicatorRows.get(indicatorRows.size() - 1).ma;
        if (maLatest == null) summary.add("maLatest", JsonNull.INSTANCE);
        else summary.addProperty("maLatest", canonical(maLatest));
        summary.addProperty("maSampleCount", maCount);
        return summary;
    }

    private static JsonObject rangeJson(List<MarketRow> rows) {
        JsonObject range = new JsonObject();
        range.addProperty("startDate", rows.get(0).date);
        range.addProperty("endDate", rows.get(rows.size() - 1).date);
        range.addProperty("count", rows.size());
        return range;
    }

    private static JsonArray rowsJson(List<MarketRow> rows) {
        JsonArray array = new JsonArray();
        for (MarketRow row : rows) array.add(rowJson(row));
        return array;
    }

    private static JsonObject rowJson(MarketRow row) {
        JsonObject value = new JsonObject();
        value.addProperty("date", row.date);
        value.addProperty("close", canonical(row.close));
        return value;
    }

    private static JsonArray indicatorRowsJson(List<IndicatorRow> rows) {
        JsonArray array = new JsonArray();
        for (IndicatorRow row : rows) {
            JsonObject value = new JsonObject();
            value.addProperty("date", row.date);
            value.addProperty("close", canonical(row.close));
            if (row.changePct == null) value.add("changePct", JsonNull.INSTANCE);
            else value.addProperty("changePct", canonical(row.changePct));
            if (row.ma == null) value.add("ma", JsonNull.INSTANCE);
            else value.addProperty("ma", canonical(row.ma));
            array.add(value);
        }
        return array;
    }

    private static JsonObject inputCore(MarketInput input) {
        JsonObject core = new JsonObject();
        core.addProperty("componentId", INPUT);
        core.addProperty("schemaVersion", SCHEMA_VERSION);
        core.addProperty("source", input.source);
        core.addProperty("symbol", input.symbol);
        core.add("rows", rowsJson(input.rows));
        return core;
    }

    private static JsonObject indicatorsCore(String source, String symbol, int period, String inputHash,
                                              List<IndicatorRow> rows) {
        JsonObject core = new JsonObject();
        core.addProperty("componentId", INDICATORS);
        core.addProperty("schemaVersion", SCHEMA_VERSION);
        core.addProperty("source", source);
        core.addProperty("symbol", symbol);
        core.addProperty("period", period);
        core.addProperty("inputSha256", inputHash);
        core.add("rows", indicatorRowsJson(rows));
        return core;
    }

    private static JsonObject chartCore(ParsedIndicators parsed, JsonArray categories, JsonArray series) {
        JsonObject core = new JsonObject();
        core.addProperty("componentId", CHART);
        core.addProperty("schemaVersion", SCHEMA_VERSION);
        core.addProperty("source", parsed.source);
        core.addProperty("symbol", parsed.symbol);
        core.addProperty("period", parsed.period);
        core.addProperty("inputSha256", parsed.snapshotSha256);
        core.addProperty("sourceSnapshotSha256", parsed.inputSha256);
        core.add("categories", categories);
        core.add("series", series);
        return core;
    }

    private static JsonElement parseJson(String text) {
        if (text == null || text.trim().isEmpty()) throw bad("行情文本不能为空，请填写或导入 JSON");
        if (text.length() > MAX_TEXT_LENGTH) throw bad("行情文本过大，请控制在 " + MAX_ROWS + " 条记录以内");
        try {
            JsonReader reader = new JsonReader(new StringReader(text));
            reader.setStrictness(Strictness.STRICT);
            JsonElement value = JSON.fromJson(reader, JsonElement.class);
            if (reader.peek() != JsonToken.END_DOCUMENT) throw bad("行情文本不是有效的 JSON");
            if (value == null || value.isJsonNull()) throw bad("行情数据须为 JSON 对象");
            return value;
        } catch (JsonParseException | IOException e) {
            throw bad("行情文本不是有效的 JSON");
        }
    }

    private static MarketInput readRawInput(JsonElement root) {
        JsonObject obj = requireObject(root, "行情数据须为 JSON 对象");
        rejectSensitive(obj);
        requireKeys(obj, RAW_INPUT_KEYS, "行情输入仅支持 source、symbol、rows 字段");
        String source = readLabel(obj, "source", "行情来源", 300, "请填写行情来源 source");
        String symbol = readLabel(obj, "symbol", "行情标的", 80, "请填写行情标的 symbol");
        List<MarketRow> rows = readRows(obj.get("rows"), ROW_KEYS, false);
        return new MarketInput(source, symbol, rows);
    }

    private static SavedInput readInputForIndicators(String text) {
        JsonElement root = parseJson(text);
        JsonObject obj = requireObject(root, "行情数据须为 JSON 对象");
        rejectSensitive(obj);
        JsonElement component = obj.get("componentId");
        if (component != null) {
            if (!component.isJsonPrimitive() || !component.getAsJsonPrimitive().isString()) {
                throw bad("行情快照 componentId 无效");
            }
            if (!INPUT.equals(component.getAsString())) {
                throw bad("请先保存有效的 market.input 行情快照");
            }
            return new SavedInput(readSavedInput(obj));
        }
        MarketInput input = readRawInputObject(obj);
        return new SavedInput(input);
    }

    private static MarketInput readSavedInput(JsonObject obj) {
        requireKeys(obj, INPUT_SNAPSHOT_KEYS, "已保存行情快照包含未知字段，请重新保存 market.input");
        requireVersion(obj);
        String source = readLabel(obj, "source", "行情来源", 300, "请填写行情来源 source");
        String symbol = readLabel(obj, "symbol", "行情标的", 80, "请填写行情标的 symbol");
        List<MarketRow> rows = readRows(obj.get("rows"), ROW_KEYS, false);
        verifyRange(obj.get("range"), rows);
        String claimed = readHash(obj, "snapshotSha256", "行情快照哈希 snapshotSha256 无效");
        String actual = hashJson(inputCore(new MarketInput(source, symbol, rows)));
        if (!actual.equals(claimed)) throw bad("行情快照哈希校验失败，请重新保存 market.input");
        return new MarketInput(source, symbol, rows);
    }

    private static MarketInput readRawInputObject(JsonObject obj) {
        requireKeys(obj, RAW_INPUT_KEYS, "行情输入仅支持 source、symbol、rows 字段");
        String source = readLabel(obj, "source", "行情来源", 300, "请填写行情来源 source");
        String symbol = readLabel(obj, "symbol", "行情标的", 80, "请填写行情标的 symbol");
        List<MarketRow> rows = readRows(obj.get("rows"), ROW_KEYS, false);
        return new MarketInput(source, symbol, rows);
    }

    private static ParsedIndicators readIndicatorsForChart(String text) {
        JsonElement root = parseJson(text);
        JsonObject obj = requireObject(root, "指标数据须为 JSON 对象");
        rejectSensitive(obj);
        JsonElement component = obj.get("componentId");
        if (component == null || !component.isJsonPrimitive() || !component.getAsJsonPrimitive().isString()
                || !INDICATORS.equals(component.getAsString())) {
            throw bad("请先保存有效的 market.indicators 指标结果");
        }
        requireKeys(obj, INDICATOR_KEYS, "已保存指标快照包含未知字段，请重新保存 market.indicators");
        requireVersion(obj);
        String source = readLabel(obj, "source", "行情来源", 300, "请填写行情来源 source");
        String symbol = readLabel(obj, "symbol", "行情标的", 80, "请填写行情标的 symbol");
        int period = readInt(obj.get("period"), "指标周期 period", MIN_PERIOD, MAX_PERIOD);
        String inputHash = readHash(obj, "inputSha256", "行情快照哈希 inputSha256 无效");
        String claimedSnapshot = readHash(obj, "snapshotSha256", "指标快照哈希 snapshotSha256 无效");
        List<IndicatorRow> claimedRows = readIndicatorRows(obj.get("rows"));
        List<MarketRow> marketRows = claimedRows.stream().map(row -> new MarketRow(row.date, row.close)).toList();
        verifyRange(obj.get("range"), marketRows);
        List<IndicatorRow> expectedRows = computeIndicatorRows(marketRows, period);
        for (int i = 0; i < expectedRows.size(); i++) {
            IndicatorRow expected = expectedRows.get(i);
            IndicatorRow claimed = claimedRows.get(i);
            if (!sameDecimal(expected.changePct, claimed.changePct) || !sameDecimal(expected.ma, claimed.ma)) {
                throw bad("指标快照与收盘价不一致或哈希校验失败，请重新保存 market.indicators");
            }
        }
        String actualSnapshot = hashJson(indicatorsCore(source, symbol, period, inputHash, expectedRows));
        if (!actualSnapshot.equals(claimedSnapshot)) {
            throw bad("指标快照哈希校验失败，请重新保存 market.indicators");
        }
        return new ParsedIndicators(source, symbol, period, inputHash, claimedSnapshot, expectedRows);
    }

    private static List<IndicatorRow> readIndicatorRows(JsonElement element) {
        JsonArray array = requireArray(element, "指标 rows 须为数组");
        if (array.size() < MIN_ROWS || array.size() > MAX_ROWS) {
            throw bad("指标 rows 需包含 " + MIN_ROWS + "–" + MAX_ROWS + " 条记录");
        }
        List<IndicatorRow> rows = new ArrayList<>();
        LocalDate previousDate = null;
        for (int i = 0; i < array.size(); i++) {
            int index = i + 1;
            JsonObject row = requireObject(array.get(i), "第 " + index + " 条指标数据须为对象");
            rejectSensitive(row);
            requireKeys(row, INDICATOR_ROW_KEYS, "第 " + index + " 条指标数据仅支持 date、close、changePct、ma 字段");
            String date = readDate(row.get("date"), index);
            LocalDate parsed = parseDate(date, index);
            if (previousDate != null && !parsed.isAfter(previousDate)) {
                throw bad("第 " + index + " 条行情日期须晚于前一条且不能重复");
            }
            previousDate = parsed;
            BigDecimal close = readPrice(row.get("close"), index);
            BigDecimal changePct = readNullableCalc(row.get("changePct"), index, "changePct");
            BigDecimal ma = readNullableCalc(row.get("ma"), index, "ma");
            rows.add(new IndicatorRow(date, close, changePct, ma));
        }
        return rows;
    }

    private static List<MarketRow> readRows(JsonElement element, Set<String> allowedRowKeys, boolean indicator) {
        JsonArray array = requireArray(element, "行情 rows 须为数组");
        if (array.size() < MIN_ROWS || array.size() > MAX_ROWS) {
            throw bad("行情需包含 " + MIN_ROWS + "–" + MAX_ROWS + " 条记录");
        }
        List<MarketRow> rows = new ArrayList<>();
        LocalDate previousDate = null;
        for (int i = 0; i < array.size(); i++) {
            int index = i + 1;
            JsonObject row = requireObject(array.get(i), "第 " + index + " 条行情须为对象");
            rejectSensitive(row);
            requireKeys(row, allowedRowKeys, "第 " + index + " 条行情仅支持 date、close 字段");
            String date = readDate(row.get("date"), index);
            LocalDate parsed = parseDate(date, index);
            if (previousDate != null && !parsed.isAfter(previousDate)) {
                throw bad("第 " + index + " 条行情日期须晚于前一条且不能重复");
            }
            previousDate = parsed;
            BigDecimal close = readPrice(row.get("close"), index);
            rows.add(new MarketRow(date, close));
        }
        return rows;
    }

    private static String readDate(JsonElement element, int index) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw bad("第 " + index + " 条行情日期须为真实日期，格式 YYYY-MM-DD");
        }
        String date = element.getAsString();
        if (!DATE_PATTERN.matcher(date).matches()) {
            throw bad("第 " + index + " 条行情日期须为真实日期，格式 YYYY-MM-DD");
        }
        return date;
    }

    private static LocalDate parseDate(String date, int index) {
        try {
            LocalDate parsed = LocalDate.parse(date, DATE_FORMAT);
            if (parsed.getYear() < 1) throw new DateTimeParseException("year", date, 0);
            return parsed;
        } catch (DateTimeParseException e) {
            throw bad("第 " + index + " 条行情日期须为真实日期，格式 YYYY-MM-DD");
        }
    }

    private static BigDecimal readPrice(JsonElement element, int index) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad("第 " + index + " 条行情收盘价须为数值");
        }
        BigDecimal raw;
        try {
            raw = element.getAsBigDecimal();
        } catch (RuntimeException e) {
            throw bad("第 " + index + " 条行情收盘价须为数值");
        }
        if (raw.signum() <= 0 || raw.abs().compareTo(MAX_PRICE) > 0) {
            throw bad("第 " + index + " 条行情收盘价须为有限正数");
        }
        BigDecimal stripped = raw.stripTrailingZeros();
        if (stripped.scale() > 20 || stripped.precision() > 30) {
            throw bad("第 " + index + " 条行情收盘价须为有限正数");
        }
        return canonical(raw);
    }

    private static BigDecimal readNullableCalc(JsonElement element, int index, String field) {
        if (element == null || element.isJsonNull()) return null;
        if (!element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad("第 " + index + " 条指标数据 " + field + " 须为数值或 null");
        }
        BigDecimal raw;
        try {
            raw = element.getAsBigDecimal();
        } catch (RuntimeException e) {
            throw bad("第 " + index + " 条指标数据 " + field + " 须为数值或 null");
        }
        if (raw.abs().compareTo(MAX_CALC) > 0) {
            throw bad("第 " + index + " 条指标数据 " + field + " 数值超出范围");
        }
        return canonical(raw);
    }

    private static boolean sameDecimal(BigDecimal left, BigDecimal right) {
        if (left == null || right == null) return left == right;
        return left.compareTo(right) == 0;
    }

    private static String readLabel(JsonObject obj, String key, String label, int max, String missing) {
        JsonElement element = obj.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw bad(missing);
        }
        String value = element.getAsString().trim();
        if (value.isEmpty()) throw bad(missing);
        if (value.length() > max) throw bad(label + " " + key + " 不能超过 " + max + " 字符");
        for (int i = 0; i < value.length(); i++) {
            if (Character.isISOControl(value.charAt(i))) {
                throw bad(label + " " + key + " 包含非法控制字符");
            }
        }
        if (SENSITIVE_VALUE.matcher(value).find()) {
            throw bad(label + "包含疑似凭据，请移除后再提交");
        }
        return value;
    }

    private static int readInt(JsonElement element, String label, int min, int max) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad(label + "须为 " + min + "–" + max + " 的整数");
        }
        BigDecimal value;
        try {
            value = element.getAsBigDecimal();
        } catch (RuntimeException e) {
            throw bad(label + "须为 " + min + "–" + max + " 的整数");
        }
        int result;
        try {
            result = value.intValueExact();
        } catch (ArithmeticException e) {
            throw bad(label + "须为 " + min + "–" + max + " 的整数");
        }
        if (result < min || result > max) throw bad(label + "须为 " + min + "–" + max + " 的整数");
        return result;
    }

    private static void requireVersion(JsonObject obj) {
        JsonElement element = obj.get("schemaVersion");
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad("schemaVersion 须为 1");
        }
        BigDecimal version;
        try {
            version = element.getAsBigDecimal();
        } catch (RuntimeException e) {
            throw bad("schemaVersion 须为 1");
        }
        if (version.compareTo(BigDecimal.ONE) != 0) throw bad("schemaVersion 须为 1");
    }

    private static String readHash(JsonObject obj, String key, String message) {
        JsonElement element = obj.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw bad(message);
        }
        String value = element.getAsString();
        if (!HEX64.matcher(value).matches()) throw bad(message);
        return value;
    }

    private static void verifyRange(JsonElement element, List<MarketRow> rows) {
        JsonObject range = requireObject(element, "行情范围 range 无效");
        rejectSensitive(range);
        requireKeys(range, RANGE_KEYS, "行情范围 range 仅支持 startDate、endDate、count 字段");
        int count = readInt(range.get("count"), "行情范围 count", MIN_ROWS, MAX_ROWS);
        JsonElement start = range.get("startDate");
        JsonElement end = range.get("endDate");
        if (start == null || !start.isJsonPrimitive() || !start.getAsJsonPrimitive().isString()
                || end == null || !end.isJsonPrimitive() || !end.getAsJsonPrimitive().isString()
                || count != rows.size()
                || !rows.get(0).date.equals(start.getAsString())
                || !rows.get(rows.size() - 1).date.equals(end.getAsString())) {
            throw bad("行情范围 range 与记录不一致，请重新保存上游结果");
        }
    }

    private static JsonObject requireObject(JsonElement element, String message) {
        if (element == null || !element.isJsonObject()) throw bad(message);
        return element.getAsJsonObject();
    }

    private static JsonArray requireArray(JsonElement element, String message) {
        if (element == null || !element.isJsonArray()) throw bad(message);
        return element.getAsJsonArray();
    }

    private static void requireKeys(JsonObject obj, Set<String> allowed, String message) {
        for (String key : obj.keySet()) {
            if (!allowed.contains(key)) throw bad(message);
        }
    }

    private static void rejectSensitive(JsonElement element) {
        if (element == null || element.isJsonNull()) return;
        if (element.isJsonObject()) {
            for (Map.Entry<String, JsonElement> entry : element.getAsJsonObject().entrySet()) {
                if (SENSITIVE_KEY.matcher(entry.getKey()).find()) {
                    throw bad("输入包含疑似凭据字段，请移除后再提交");
                }
                rejectSensitive(entry.getValue());
            }
        } else if (element.isJsonArray()) {
            for (JsonElement item : element.getAsJsonArray()) rejectSensitive(item);
        } else if (element.isJsonPrimitive() && element.getAsJsonPrimitive().isString()) {
            if (SENSITIVE_VALUE.matcher(element.getAsString()).find()) {
                throw bad("输入包含疑似凭据，请移除后再提交");
            }
        }
    }

    private static BigDecimal canonical(BigDecimal value) {
        if (value.signum() == 0) return BigDecimal.ZERO;
        BigDecimal stripped = value.stripTrailingZeros();
        if (stripped.scale() < 0) stripped = stripped.setScale(0);
        return stripped;
    }

    private static String hashJson(JsonElement element) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(COMPACT.toJson(element).getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private record MarketRow(String date, BigDecimal close) {}
    private record IndicatorRow(String date, BigDecimal close, BigDecimal changePct, BigDecimal ma) {}
    private record MarketInput(String source, String symbol, List<MarketRow> rows) {}
    private record SavedInput(MarketInput input) {}
    private record ParsedIndicators(String source, String symbol, int period, String inputSha256,
                                    String snapshotSha256, List<IndicatorRow> rows) {}
}
