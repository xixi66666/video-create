package cn.creator.workbench.api;

/*
 * 文件职责：工作区命令的请求 DTO（type + payload + expectedVersion）。
 * 关键依赖：jakarta.validation 约束注解；Gson 按字段名反序列化。
 * 被谁调用：ApiController.command 的 @RequestBody 映射结果，随后交给 WorkspaceService.execute。
 * 重要边界：
 *   1) payload 用 Gson 的 JsonObject 承载，故意不做强类型建模：49 个节点的产物结构差异大，
 *      逐条建 DTO 会让契约与 catalog.json 逐渐脱节；真正的字段校验在 WorkspaceService 内完成。
 *   2) expectedVersion 是乐观锁依据，必须由前端携带「读取时的版本号」，服务端不接受缺省。
 *   3) 记录类不可变；这里的校验只覆盖「有没有值」，不覆盖业务合法性。
 */
import com.google.gson.JsonObject;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;

/**
 * 工作区命令。
 *
 * @param type 命令类型，如 CREATE_PROJECT / SAVE_NODE / APPROVE_GATE；未知类型由服务层拒绝
 * @param payload 命令参数，结构随 type 变化，不能为 null
 * @param expectedVersion 前端读取时的 workspace.version，用于乐观锁校验；不能为 null 且不小于 0
 *                        <p>不可变值对象：由 Gson 反射构造，因此不要依赖构造器做校验。</p>
 */
public record WorkspaceCommand(@NotBlank String type, @NotNull JsonObject payload, @NotNull @PositiveOrZero Long expectedVersion) {}
