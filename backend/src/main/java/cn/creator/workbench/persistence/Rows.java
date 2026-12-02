package cn.creator.workbench.persistence;

/*
 * 文件职责：关系化工作区各表的行对象（POJO）集合，供 MyBatis 直接反射赋值。
 * 关键依赖：mybatis.configuration.map-underscore-to-camel-case=true，因此列 lock_version
 *           自动映射到字段 lockVersion；字段名与列名的驼峰对应关系不能随意改。
 * 被谁调用：RelationalMapper 的返回类型与入参；WorkspaceStore 负责在行对象与 JSON 视图之间转换。
 * 重要边界：
 *   1) 字段全部 public 是刻意的：MyBatis 无需 setter，WorkspaceStore 也能直接读写。
 *      这些类只在持久层内部流转，不作为 API 响应体，避免把表结构直接暴露给前端。
 *   2) 全部是可变对象，一轮查询一轮复用，禁止跨线程共享或长期缓存。
 *   3) 可空列的字符串字段用 null 表示「无值」，不要用 "" 兜底，否则读回 JSON 时会多出空字段。
 *   4) 金额一律 BigDecimal（DECIMAL(12,2)），不要改成 double，避免预算与账目出现精度误差。
 */
import java.math.BigDecimal;

// 【设计约定】每个静态内部类对应一张表；外层 Rows 只作命名空间，因此构造器私有、不实例化。
/** 关系表的行对象；字段公开，由 MyBatis 直接反射映射。 */
public final class Rows {
    private Rows() {}

    /** project 表：作品主档，是一个作品的节点、平台、拍板与绑定的聚合根。 */
    public static class Project {
        // 基本文本列：title/brief 的长度与内容由服务层校验，数据库侧只负责存储。
        public String id, title, brief, template, poster, createdAt;
        /** 预算，单位与前端一致（元），DECIMAL(12,2)，读回后直接作为 JSON number 输出。 */
        public BigDecimal budget;
        /** 示例作品标记：1 = 模板自带示例，0 = 用户真实作品；示例数据不参与正式统计。 */
        public int sample;
        /** 乐观锁版本号，UPDATE 时作为 WHERE 条件，影响行数为 0 即视为冲突。 */
        public long lockVersion;
    }

    /** node_instance 表：49 个活动节点在某作品下的运行实例（状态、草稿、产物、修订号）。 */
    public static class Node {
        public String projectId, nodeId, status, draft, output, skipReason, updatedAt;
        /** 节点修订号：只在提交完成产物时 +1，是依赖快照与拍板指纹的计算依据。 */
        public int revision;
    }

    /** node_dependency 表：节点依赖快照（依赖哪个节点、依赖建立时上游的修订号）。 */
    public static class Dependency {
        public String projectId, nodeId, dependsOn;
        /** 建立依赖时上游节点的 revision，用于判断上游产物是否已变化。 */
        public int depRevision;
    }

    /** approval_decision 表：人工拍板记录；平台级拍板的 gateId 会带 :平台 后缀。 */
    public static class Approval {
        public String projectId, gateId, fingerprint, decision, decidedAt;
    }

    /** archived_node 表：已退役节点（如 N01）的产物与绑定归档，payload 为 JSON 文本。 */
    public static class Archived {
        public String projectId, nodeId, payload;
    }

    /** model_profile 表：模型档案，name 供列表展示，payload 保存完整档案 JSON。 */
    public static class Model {
        public String id, name, payload;
    }

    /** model_binding 表：能力到模型的绑定；scopeType 取 GLOBAL/AGENT/PROJECT/NODE。 */
    public static class Binding {
        public String scopeType, scopeId, capability, modelId;
    }

    /** task 表：制作计划与自动推进检查产生的任务记录；deletedAt 非空表示软删除。 */
    public static class Task {
        public String id, projectId, nodeId, title, status, detail, createdAt, deletedAt;
    }

    /** asset 表：作品素材清单，fileRef 指向 /api/v1/files/{id}，字节内容另行存储。 */
    public static class Asset {
        public String id, name, type, source, fileRef, projectId, createdAt;
        /** 字节大小，取自上传或生成时的实际长度，用于展示与容量判断。 */
        public long size;
    }

    /** idea 表：灵感速记，本机单人使用，不做去重与全文索引。 */
    public static class Idea {
        public String id, text, createdAt;
    }

    /** ledger_entry 表：收支账目，kind 取 income / cost。 */
    public static class Ledger {
        public String id, label, kind, createdAt;
        /** 金额，用 BigDecimal 存储，输出 JSON 时保持数值类型而不是字符串。 */
        public BigDecimal amount;
    }

    /** creator_profile 表：创作档案，单行（id='1'），整份档案以 JSON 存于 payload。 */
    public static class Profile {
        public String id, payload, updatedAt;
    }

    /** workspace_document 表的旧工作区行：bootstrap 时读取 payload 解析成 JSON 再迁移。 */
    public static class Legacy {
        public String id, payload;
        /** 旧文档的 revision，仅用于排查迁移，不参与新关系化存储的乐观锁。 */
        public long revision;
    }
}
