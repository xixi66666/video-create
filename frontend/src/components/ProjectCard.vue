<script setup lang="ts">
import {computed,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {progress,type Project,stages} from '../lib/domain'
import {useProjectCover} from '../lib/use-project-cover'
import Icon from './Icon.vue'
const props=defineProps<{project:Project}>(),store=useWorkbench()
const tones=['blue','sage','apricot','aurora','dunes','harbor']
const totalNodes=computed(()=>store.catalog.nodes.length)
const done=computed(()=>progress(props.project))
const percent=computed(()=>totalNodes.value?Math.round(done.value/totalNodes.value*100):0)
const progressScale=computed(()=>totalNodes.value?done.value/totalNodes.value:0)
const current=computed(()=>store.catalog.nodes.find(n=>!['COMPLETED','SKIPPED'].includes(props.project.nodes[n.id]?.status)))
const tone=computed(()=>tones.includes(props.project.poster)?props.project.poster:'blue')
const posterEl=ref<HTMLElement|null>(null)
const {coverKind,coverSrc,coverVars}=useProjectCover(()=>props.project,posterEl)
const templateName=computed(()=>props.project.template==='AI_STORY'?'AI 故事':props.project.template==='REAL_PERSON'?'真人口播':'录屏解说')
</script>
<template>
 <RouterLink :to="'/projects/'+project.id" class="project-card">
  <div ref="posterEl" :class="['poster',tone]" :data-cover-kind="coverKind" :style="coverVars">
   <img class="poster-art" :src="coverSrc" alt="" width="640" height="360" loading="lazy" decoding="async" draggable="false">
   <span v-if="project.sample" class="sample-tag">示例</span>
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
   <p class="project-node">{{current?`${current.id} · ${current.name}`:'全部节点已完成，去看看复盘结果'}}</p>
   <div class="progress-row">
    <div class="progress-line"><span :style="{transform:'scaleX('+progressScale+')'}"/></div>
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
/* 卡片：默认浅色 /projects；首页 .dashboard 下切换为深色画廊 */
.project-card{display:flex;flex-direction:column;min-width:0;background:var(--surface,#fff);border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:transform .22s ease,border-color .22s ease,box-shadow .22s ease}
.project-card:hover{transform:translateY(-3px);border-color:#C3CBE2;box-shadow:0 14px 30px rgba(24,33,61,.1)}
.project-card:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:3px}

/* 封面：16:9 全幅画面，无内边距与额外描边，避免重边 */
.project-card .poster{position:relative;display:block;width:100%;height:auto;min-height:0;aspect-ratio:16/9;margin:0;padding:0;border:0;border-radius:0;overflow:hidden;isolation:isolate;background:#0b1730;color:#fff}
.project-card .poster.blue{background:#0b1730}
.project-card .poster.sage{background:#5c8b79}
.project-card .poster.apricot{background:#b34c34}
.project-card .poster.aurora{background:#0e2038}
.project-card .poster.dunes{background:#a8663a}
.project-card .poster.harbor{background:#1c4a5a}
.project-card .poster::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(180deg,rgba(4,8,16,.16) 0%,rgba(4,8,16,0) 30%,rgba(4,8,16,0) 58%,rgba(4,8,16,.46) 100%)}
.project-card .poster-art{position:absolute;inset:0;z-index:0;display:block;width:100%;height:100%;object-fit:cover;transform:scaleX(var(--cover-mirror,1))}
/* 默认封面才应用色相与镜像；真实图片和视频首帧保持原色、不镜像，仅保留悬浮放大 */
.project-card .poster[data-cover-kind="default"] .poster-art{filter:hue-rotate(var(--cover-hue,0deg))}
.project-card .poster[data-cover-kind="image"] .poster-art,.project-card .poster[data-cover-kind="video"] .poster-art{filter:none}
/* 悬浮放大动画只在悬浮态启用，避免默认封面切到真实素材时出现翻转或闪烁过渡 */
.project-card:hover .poster-art,.project-card:focus-visible .poster-art{transform:scale(1.035) scaleX(var(--cover-mirror,1));transition:transform .45s ease}
.project-card .sample-tag{position:absolute;left:12px;top:12px;right:auto;bottom:auto;z-index:3;display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border:1px solid rgba(255,255,255,.55);border-radius:999px;background:rgba(255,249,238,.94);color:#2b1d10;font-size:12px;font-weight:650;line-height:1.5;letter-spacing:.02em;white-space:nowrap;box-shadow:0 2px 8px rgba(4,8,16,.18)}
.project-card .sample-tag::before{content:"";width:5px;height:5px;border-radius:50%;background:#e58a2b}
.project-card .poster-open{position:absolute;right:12px;bottom:12px;z-index:4;display:grid;place-items:center;width:34px;height:34px;border:1px solid rgba(255,255,255,.6);border-radius:50%;background:rgba(255,255,255,.92);color:#18213D;box-shadow:0 4px 12px rgba(4,8,16,.24);opacity:1;transform:none;transition:background .2s ease,color .2s ease,border-color .2s ease,transform .2s ease}
.project-card:hover .poster-open,.project-card:focus-visible .poster-open{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff;transform:translateY(-2px)}

/* 信息层：状态、标题、当前节点、进度、节点与平台 */
.project-card .project-card-body{display:flex;flex-direction:column;flex:1;min-width:0;padding:13px 15px 14px}
.project-card .project-meta{display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:6px;margin:0 0 7px}
.project-card .project-meta .stage-label{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:var(--soft,#EEEDFF);color:#4036C4;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.project-card .project-meta .stage-label i{flex:none;width:5px;height:5px;border-radius:50%;background:currentColor}
.project-card .project-meta .workflow-card-badge{max-width:100%;padding:3px 8px;border-radius:6px;background:#F0F2F8;color:#4B5875;font-size:12px;font-weight:500;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.project-card .project-meta>.small{padding:3px 8px;border-radius:6px;background:#F4F6FA;color:#6B7387;font-size:12px;font-weight:500;line-height:1.4}
.project-card .project-meta .badge{font-size:12px;font-weight:600;line-height:1.4;padding:3px 8px;border-radius:6px}
.project-card .project-meta .badge.warning{background:#FFF3DF;color:#8A5210}
.project-card h3{margin:0;font-size:15.5px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--ink,#18213D);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.project-card .project-node{margin:3px 0 0;font-size:12.5px;line-height:1.5;color:var(--muted,#596781);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.project-card .progress-row{display:flex;align-items:center;gap:10px;margin-top:11px}
.project-card .progress-line{flex:1;height:5px;margin:0;border-radius:999px;background:#EDF0F6;overflow:hidden}
.project-card .progress-line span{display:block;width:100%;height:100%;border-radius:inherit;background:var(--accent,#5146E5);transform-origin:left;transition:transform .5s ease}
.project-card .progress-pct{flex:none;min-width:32px;font-size:12px;font-weight:600;line-height:1;color:#4B5875;text-align:right;font-variant-numeric:tabular-nums}
.project-card .project-card-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:9px;font-size:12px;line-height:1.4;color:#4B5875;font-variant-numeric:tabular-nums}
.project-card .project-card-foot .muted{color:#7A84A0}
.project-card .platforms{display:flex;gap:4px}
.project-card .platforms span{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:1px solid #E2E7F1;border-radius:6px;background:#FAFBFD;color:#4B5875;font-size:11px;font-weight:600;line-height:1}
.project-card .platforms span+span{border-color:#F1DEDA;background:#FFF8F6;color:#B0463C}

/* 首页深色画廊：单层细边、青蓝强调色 */
.dashboard .projects-section .project-card{background-color:#17191f;background-image:linear-gradient(180deg,#1a1d25 0%,#15171c 100%);border-color:rgba(255,255,255,.08);border-radius:16px;box-shadow:0 10px 26px -22px rgba(0,0,0,.9)}
.dashboard .projects-section .project-card:hover{border-color:rgba(119,221,255,.42);box-shadow:0 22px 46px -24px rgba(0,0,0,.95)}
.dashboard .projects-section .project-card:focus-visible{outline-color:#77ddff}
.dashboard .projects-section .project-card .poster::after{background:linear-gradient(180deg,rgba(4,7,12,.22) 0%,rgba(4,7,12,0) 32%,rgba(4,7,12,0) 56%,rgba(4,7,12,.55) 100%)}
.dashboard .projects-section .project-card .sample-tag{background:rgba(16,17,21,.68);border-color:rgba(255,255,255,.24);color:#f5f6f8;box-shadow:none;backdrop-filter:blur(8px)}
.dashboard .projects-section .project-card .sample-tag::before{background:#ffcf7a}
.dashboard .projects-section .project-card .poster-open{background:rgba(14,16,22,.6);border-color:rgba(255,255,255,.24);color:#f5f6f8;box-shadow:0 4px 14px rgba(0,0,0,.35);backdrop-filter:blur(8px)}
.dashboard .projects-section .project-card:hover .poster-open,.dashboard .projects-section .project-card:focus-visible .poster-open{background:#77ddff;border-color:#77ddff;color:#0b1220}
.dashboard .projects-section .project-card .project-meta .stage-label{background:rgba(119,221,255,.14);color:#9be9ff}
.dashboard .projects-section .project-card .project-meta .stage-label i{background:#77ddff}
.dashboard .projects-section .project-card .project-meta .workflow-card-badge{background:rgba(255,255,255,.07);color:#abb1bc}
.dashboard .projects-section .project-card .project-meta>.small{background:rgba(255,255,255,.06);color:#abb1bc}
.dashboard .projects-section .project-card .project-meta .badge.warning{background:rgba(255,196,107,.14);color:#ffd08c}
.dashboard .projects-section .project-card h3{color:#f5f6f8}
.dashboard .projects-section .project-card .project-node{color:#abb1bc}
.dashboard .projects-section .project-card .progress-line{background:rgba(255,255,255,.1)}
.dashboard .projects-section .project-card .progress-line span{background:linear-gradient(90deg,#5bc8ff,#77ddff)}
.dashboard .projects-section .project-card .progress-pct{color:#abb1bc}
.dashboard .projects-section .project-card .project-card-foot{color:#abb1bc}
.dashboard .projects-section .project-card .project-card-foot .muted{color:rgba(171,177,188,.72)}
.dashboard .projects-section .project-card .platforms span{border-color:rgba(255,255,255,.1);background:rgba(255,255,255,.05);color:#abb1bc}
.dashboard .projects-section .project-card .platforms span+span{border-color:rgba(255,138,120,.26);background:rgba(255,138,120,.1);color:#ffb4a6}

@media(max-width:380px){
 .project-card .project-card-body{padding:12px 13px 13px}
 .project-card h3{font-size:15px}
 .project-card .sample-tag{left:10px;top:10px}
 .project-card .poster-open{right:10px;bottom:10px;width:32px;height:32px}
}
@media(prefers-reduced-motion:reduce){
 .project-card,.project-card .poster-art,.project-card .poster-open,.project-card .progress-line span{transition:none}
 .project-card:hover{transform:none}
 .project-card:hover .poster-art,.project-card:focus-visible .poster-art{transform:scaleX(var(--cover-mirror,1));transition:none}
 .project-card:hover .poster-open,.project-card:focus-visible .poster-open{transform:none}
}
</style>
