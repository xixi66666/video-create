<script setup lang="ts">
import {computed} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {progress,type Project,stages} from '../lib/domain'
import Icon from './Icon.vue'
const props=defineProps<{project:Project}>(),store=useWorkbench()
const totalNodes=computed(()=>store.catalog.nodes.length)
const done=computed(()=>progress(props.project))
const percent=computed(()=>totalNodes.value?Math.round(done.value/totalNodes.value*100):0)
const current=computed(()=>store.catalog.nodes.find(n=>!['COMPLETED','SKIPPED'].includes(props.project.nodes[n.id]?.status)))
const templateName=computed(()=>props.project.template==='AI_STORY'?'AI 故事':props.project.template==='REAL_PERSON'?'真人口播':'录屏解说')
</script>
<template>
 <RouterLink :to="'/projects/'+project.id" class="project-card">
  <div :class="['poster',project.poster]">
   <span class="poster-mark">FRAME ORIGINAL</span>
   <span class="sample-tag" v-if="project.sample">示例</span>
   <template v-if="project.poster==='sage'">
    <span class="poster-sun" aria-hidden="true"/>
    <span class="poster-orbit" aria-hidden="true"/>
    <span class="poster-type sage-type">LESS,<br>BUT BETTER<span>把时间，留给重要的事。</span></span>
    <span class="poster-bottom">A NOTE ON LIVING INTENTIONALLY</span>
   </template>
   <template v-else-if="project.poster==='apricot'">
    <span class="poster-disc" aria-hidden="true"/>
    <span class="poster-type studio-type">STUDIO<br>OF ONE<span>一个人，也能认真创作。</span></span>
    <span class="poster-sticker" aria-hidden="true"><Icon name="ArrowUpRight" :size="22"/></span>
    <span class="poster-bottom">IDEA → MAKE → SHARE</span>
   </template>
   <template v-else>
    <span class="poster-type blue-type">日常里的<br><em>一点 AI</em></span>
    <span class="poster-window" aria-hidden="true">
     <span class="poster-dots"><i/><i/><i/></span>
     <span class="poster-code">hello, possibility.<br><b>make something</b><br>that matters_</span>
    </span>
    <span class="poster-bottom">A PRACTICAL FIELD GUIDE</span>
   </template>
   <span class="poster-open" aria-hidden="true"><Icon name="ArrowUpRight" :size="17"/></span>
  </div>
  <div class="project-card-body">
   <div class="project-meta">
    <span class="stage-label"><i aria-hidden="true"/>{{current?stages[current.stage]:'已完成'}}</span>
    <span v-if="project.workflow" class="badge workflow-card-badge" :title="'工作流固定版本：'+project.workflow.name+' v'+project.workflow.version">{{project.workflow.name}} · v{{project.workflow.version}}</span>
    <span v-if="!project.workflow" class="muted small">{{templateName}}</span>
    <span v-if="project.status&&project.status!=='ACTIVE'" class="badge warning">{{project.status==='PAUSED'?'已暂停':'已放弃'}}</span>
   </div>
   <h3 :title="project.title">{{project.title}}</h3>
   <p>{{current?`${current.id} · ${current.name}`:'全部节点已完成，去看看复盘结果'}}</p>
   <div class="progress-row">
    <div class="progress-line"><span :style="{transform:'scaleX('+done/totalNodes+')'}"/></div>
    <span class="progress-pct">{{percent}}%</span>
   </div>
   <div class="project-card-foot">
    <span>{{done}}<span class="muted"> / {{totalNodes}} 个节点</span></span>
    <div class="platforms">
     <span v-if="project.platforms.includes('DOUYIN')" title="抖音">抖</span>
     <span v-if="project.platforms.includes('XIAOHONGSHU')" title="小红书">红</span>
    </div>
   </div>
  </div>
 </RouterLink>
</template>
<style scoped>
.project-card{display:flex;flex-direction:column;min-width:0;background:var(--surface,#fff);border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:transform .2s ease,border-color .2s ease,box-shadow .2s ease}
.project-card:hover{transform:translateY(-3px);border-color:#C3CBE2;box-shadow:0 14px 30px rgba(24,33,61,.09)}
.project-card:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:3px}

/* 封面：三种固定艺术方向，纯样式绘制，不依赖外部图片 */
.project-card .poster{position:relative;width:100%;height:auto;min-height:168px;aspect-ratio:16/9.4;margin:0;padding:0;border-radius:0;overflow:hidden;isolation:isolate;background:#DDE5F5;color:#1C2B57}
.project-card .poster.sage{background:#DCE7D6;color:#223A2C}
.project-card .poster.blue{background:#DDE5F5;color:#1C2B57}
.project-card .poster.apricot{background:#F2D7C2;color:#4A2918}
.project-card .poster-mark{position:absolute;left:16px;top:14px;z-index:4;font-size:10px;line-height:1.4;letter-spacing:.16em;font-weight:700;opacity:.72;white-space:nowrap}
.project-card .sample-tag{position:absolute;right:12px;top:11px;z-index:5;font-size:12px;font-weight:600;line-height:1.5;padding:2px 9px;border-radius:999px;background:rgba(255,255,255,.9);color:#18213D;border:1px solid rgba(24,33,61,.08)}
.project-card .poster-type{position:absolute;z-index:2;line-height:1;font-weight:750;letter-spacing:-.04em}
.project-card .poster-type span{display:block;font-size:12px;line-height:1.5;letter-spacing:.04em;margin-top:9px;font-weight:600;white-space:normal}
.project-card .poster-bottom{position:absolute;left:16px;bottom:12px;z-index:2;right:54px;display:-webkit-box;font-size:10.5px;line-height:1.4;letter-spacing:.12em;font-weight:700;opacity:.7;white-space:normal;overflow-wrap:anywhere;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* sage：留白、圆日与轨道 */
.project-card .poster-sun{position:absolute;right:-24px;top:34px;width:138px;height:138px;border-radius:50%;background:#F7F2DE;z-index:0}
.project-card .poster-orbit{position:absolute;right:12px;top:16px;width:86px;height:150px;border:1.5px solid rgba(47,84,62,.3);border-radius:50%;transform:rotate(28deg);z-index:1;pointer-events:none}
.project-card .sage-type{left:16px;top:42px;font-size:28px;color:#213A2B;white-space:nowrap}
.project-card .sage-type span{margin-top:10px;color:#33523F}

/* apricot：暖色工作室与徽章 */
.project-card .poster-disc{position:absolute;right:-22px;bottom:-44px;width:150px;height:150px;border-radius:50%;background:#FAEBDD;z-index:0}
.project-card .studio-type{left:16px;top:42px;font-size:29px;line-height:.98;color:#472615;white-space:nowrap}
.project-card .studio-type span{margin-top:10px;color:#6A3A22}
.project-card .poster-sticker{position:absolute;right:14px;top:40px;z-index:3;width:46px;height:46px;border-radius:50%;background:#B25B35;color:#FFF3E6;display:grid;place-items:center;transform:rotate(8deg);box-shadow:0 6px 14px rgba(96,44,22,.22)}

/* blue：冷色纸张与代码窗口 */
.project-card .blue-type{left:16px;top:46px;font-family:'Microsoft YaHei','Segoe UI',sans-serif;font-size:25px;line-height:1.24;letter-spacing:-.01em;font-weight:700;color:#1B2B5A;white-space:nowrap}
.project-card .blue-type em{font-style:normal;color:#4257B8}
.project-card .poster-window{position:absolute;right:14px;top:44px;z-index:3;width:44%;max-width:158px;min-width:104px;padding:8px 9px;border-radius:10px;background:#FBFCFE;border:1px solid #BFCBE4;box-shadow:0 8px 18px rgba(42,60,112,.12);transform:rotate(-4deg);color:#31426F}
.project-card .poster-dots{display:flex;gap:3px;margin-bottom:5px}
.project-card .poster-dots i{display:block;width:4px;height:4px;border-radius:50%;background:#A9B6D6}
.project-card .poster-code{display:block;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10px;line-height:1.65;color:#7B87A6;white-space:nowrap}
.project-card .poster-code b{color:#3B4F94;font-weight:650}

.project-card .poster-open{position:absolute;right:12px;bottom:12px;z-index:6;width:32px;height:32px;border-radius:50%;background:#fff;color:#18213D;display:grid;place-items:center;box-shadow:0 4px 10px rgba(24,33,61,.14);opacity:0;transform:translateY(4px);transition:opacity .18s ease,transform .18s ease}
.project-card:hover .poster-open,.project-card:focus-visible .poster-open{opacity:1;transform:none}
@media(hover:none){.project-card .poster-open{opacity:1;transform:none}}

/* 卡片信息层 */
.project-card-body{display:flex;flex-direction:column;flex:1;padding:14px 16px 15px;min-width:0}
.project-meta{display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.project-meta .stage-label{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;line-height:1.4;color:#4036C4;background:var(--soft,#EEEDFF);padding:3px 9px;border-radius:999px;white-space:nowrap}
.project-meta .stage-label i{width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.project-meta .workflow-card-badge{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#F0F2F8;color:#4B5875;font-size:12px;font-weight:500;padding:3px 8px;border-radius:6px}
.project-meta>.small{font-size:12px;font-weight:500;color:#6B7387;background:#F4F6FA;padding:3px 8px;border-radius:6px;line-height:1.4}
.project-meta .badge{font-size:12px;font-weight:600;padding:3px 8px;border-radius:6px;line-height:1.4}
.project-meta .badge.warning{background:#FFF3DF;color:#8A5210}
.project-card h3{margin:0;font-size:16px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--ink,#18213D);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.project-card-body>p{margin:4px 0 0;font-size:13px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}

.project-card .progress-row{display:flex;align-items:center;gap:10px;margin-top:14px}
.project-card .progress-line{flex:1;height:5px;margin:0;background:#EDF0F6;border-radius:999px;overflow:hidden}
.project-card .progress-line span{display:block;height:100%;width:100%;border-radius:inherit;background:var(--accent,#5146E5);transform-origin:left;transition:transform .5s ease}
.project-card .progress-pct{flex:none;font-size:12px;font-weight:600;color:#4B5875;font-variant-numeric:tabular-nums;line-height:1;min-width:34px;text-align:right}
.project-card .project-card-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;font-size:12px;line-height:1.4;color:#4B5875;font-variant-numeric:tabular-nums}
.project-card .project-card-foot .muted{color:#7A84A0}
.project-card .platforms{display:flex;gap:4px}
.project-card .platforms span{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;font-size:11px;font-weight:600;line-height:1;border:1px solid #E2E7F1;border-radius:6px;color:#4B5875;background:#FAFBFD}
.project-card .platforms span+span{color:#B0463C;border-color:#F1DEDA;background:#FFF8F6}

@media(prefers-reduced-motion:reduce){
 .project-card,.project-card .poster-open,.project-card .progress-line span{transition:none}
 .project-card:hover{transform:none}
}
</style>
