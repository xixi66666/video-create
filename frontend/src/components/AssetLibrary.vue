<script setup lang="ts">
import {computed,onUnmounted,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import AssetMetadataDialog from './AssetMetadataDialog.vue'
import AssetReuseDialog from './AssetReuseDialog.vue'
import CharacterLibrary from './CharacterLibrary.vue'
import {assetMetadata,assetTypeKind,collectAssetTags,filterLibraryFolders,groupAssetsByProject,reuseBlockedReason,rightsStatusBadge,rightsStatusNames,RIGHTS_STATUSES,type AssetFilters,type AssetMetadataPayload,type AssetTypeFilter,type AssetTypeKind,type ReuseAssetPayload,type RightsFilter} from '../lib/asset-library'
import type {Asset} from '../lib/domain'

const store=useWorkbench()
const assetInput=ref<HTMLInputElement|null>(null)
const libraryProjectId=ref(''),search=ref(''),typeFilter=ref<AssetTypeFilter>('ALL'),tagFilter=ref(''),rightsFilter=ref<RightsFilter>('ALL')
const folder=ref(''),preview=ref<{url:string;asset:Asset}|null>(null)
const busy=ref(false)
const editOpen=ref(false),editingAsset=ref<Asset|null>(null),editError=ref('')
const reuseOpen=ref(false),reusingAsset=ref<Asset|null>(null),reuseError=ref('')
const serverReady=computed(()=>store.connection==='server')
const allFolders=computed(()=>groupAssetsByProject(store.state.assets,store.state.projects))
const filters=computed<AssetFilters>(()=>({keyword:search.value,type:typeFilter.value,tag:tagFilter.value,rights:rightsFilter.value}))
const filteredFolders=computed(()=>filterLibraryFolders(store.state.assets,store.state.projects,filters.value))
const currentFolderAll=computed(()=>allFolders.value.find(group=>group.id===folder.value)??null)
const currentFolder=computed(()=>filteredFolders.value.find(group=>group.id===folder.value)??null)
const currentAssets=computed(()=>currentFolder.value?.assets??[])
const currentFolderTitle=computed(()=>currentFolderAll.value?.title??'未关联作品')
const filteredTotal=computed(()=>filteredFolders.value.reduce((total,group)=>total+group.assets.length,0))
const filtersActive=computed(()=>!!search.value.trim()||typeFilter.value!=='ALL'||rightsFilter.value!=='ALL'||!!tagFilter.value)
const tagOptions=computed(()=>{
 const tags=collectAssetTags(store.state.assets)
 if(tagFilter.value&&!tags.includes(tagFilter.value))tags.push(tagFilter.value)
 return tags.sort((a,b)=>a.localeCompare(b,'zh-CN'))
})
const metaById=computed<Record<string,ReturnType<typeof assetMetadata>>>(()=>Object.fromEntries(store.state.assets.map(asset=>[asset.id,assetMetadata(asset)] as const)))
const previewMeta=computed(()=>preview.value?metaOf(preview.value.asset):null)

function metaOf(asset:Asset){return metaById.value[asset.id]??assetMetadata(asset)}
const reuseBlock=(asset:Asset)=>reuseBlockedReason(asset,store.state.assets)
const reuseHint=(asset:Asset)=>metaOf(asset).rightsStatus==='PENDING'?'':reuseBlock(asset)
const folderSize=(assets:Asset[])=>assets.reduce((total,asset)=>total+asset.size,0)
const folderPreview=(assets:Asset[])=>assets.find(asset=>assetTypeKind(asset)==='IMAGE')??assets.find(asset=>assetTypeKind(asset)==='VIDEO')??assets[0]
const folderIcon=(asset?:Asset):string=>!asset?'FileText':assetTypeKind(asset)==='IMAGE'?'Image':assetTypeKind(asset)==='VIDEO'?'Film':assetTypeKind(asset)==='AUDIO'?'AudioLines':'FileText'
const typeKind=(asset:Asset):AssetTypeKind=>assetTypeKind(asset)
const folderCards=computed(()=>filteredFolders.value.map(group=>{
 const previewAsset=folderPreview(group.assets)
 const kind:AssetTypeKind=previewAsset?assetTypeKind(previewAsset):'DOCUMENT'
 return {group,preview:previewAsset,kind,icon:folderIcon(previewAsset),size:folderSize(group.assets)}
}))
function openLibraryUpload(){if(busy.value)return;if(!serverReady.value){store.toast('远端数据库未连接，不能上传素材','error');return}assetInput.value?.click()}
function openUpload(){openLibraryUpload()}
function openFolder(id:string){folder.value=id;libraryProjectId.value=id==='__none'?'':id}
function backToFolders(){folder.value='';libraryProjectId.value=''}
function clearFilters(){search.value='';typeFilter.value='ALL';tagFilter.value='';rightsFilter.value='ALL'}
async function upload(event:Event){
 const input=event.target as HTMLInputElement,file=input.files?.[0];input.value=''
 if(!file)return
 if(!serverReady.value){store.toast('远端数据库未连接，不能上传素材','error');return}
 if(file.size>50*1024*1024){store.toast('当前单文件最大 50MB','error');return}
 busy.value=true
 try{await store.addAsset(file,libraryProjectId.value)}finally{busy.value=false}
}
async function view(asset:Asset){
 try{closePreview();preview.value={asset,url:await store.assetUrl(asset)}}
 catch{store.toast('无法读取素材原件，请检查存储位置','error')}
}
function closePreview(){if(preview.value?.url.startsWith('blob:'))URL.revokeObjectURL(preview.value.url);preview.value=null}
function openEdit(asset:Asset){if(!serverReady.value){store.toast('远端数据库未连接，不能修改素材','error');return}editingAsset.value=asset;editError.value='';editOpen.value=true}
function closeEdit(){if(busy.value)return;editOpen.value=false;editingAsset.value=null;editError.value=''}
async function saveMetadata(payload:AssetMetadataPayload){
 busy.value=true;editError.value=''
 try{
  const ok=await store.command({type:'UPDATE_ASSET_METADATA',payload},'素材标签与授权信息已保存')
  if(ok){editOpen.value=false;editingAsset.value=null}else editError.value='保存失败，未写入数据库。请查看页面提示后重试。'
 }finally{busy.value=false}
}
function openReuse(asset:Asset){
 if(!serverReady.value){store.toast('远端数据库未连接，不能复用素材','error');return}
 const reason=reuseBlock(asset)
 if(reason){store.toast(reason,'error');return}
 reusingAsset.value=asset;reuseError.value='';reuseOpen.value=true
}
function closeReuse(){if(busy.value)return;reuseOpen.value=false;reusingAsset.value=null;reuseError.value=''}
async function confirmReuse(payload:ReuseAssetPayload){
 busy.value=true;reuseError.value=''
 try{
  const target=store.state.projects.find(project=>project.id===payload.projectId)
  const ok=await store.command({type:'REUSE_ASSET',payload},`已复用到${target?`「${target.title}」`:''}`)
  if(ok){reuseOpen.value=false;reusingAsset.value=null}else reuseError.value='复用失败，未创建新素材。请查看页面提示后重试。'
 }finally{busy.value=false}
}
onUnmounted(closePreview)
defineExpose({openUpload})
</script>
<template>
<div class="asset-library">
 <CharacterLibrary/>
 <section class="asset-files" aria-labelledby="asset-files-heading">
  <div class="asset-section-divider" role="separator"><span id="asset-files-heading">素材文件与跨作品复用</span></div>
  <input type="file" ref="assetInput" hidden @change="upload">
  <div class="info-strip asset-storage">
   <span class="asset-storage-icon" aria-hidden="true"><Icon name="HardDrive" :size="17"/></span>
   <span class="asset-storage-copy">{{serverReady?'素材原件与元数据保存在远端 MySQL 数据库':'远端数据库未连接，不能上传或修改素材；不会改用浏览器本地存储'}}。请保存来源与使用授权，并单独备份数据库。</span>
   <label class="asset-project-link">上传时关联作品<select v-model="libraryProjectId" :disabled="!serverReady"><option value="">不关联</option><option v-for="p in store.actualProjects" :key="p.id" :value="p.id">{{p.title}}</option></select></label>
  </div>
  <div v-if="folder" class="asset-folder-head">
   <button type="button" class="btn asset-back" @click="backToFolders"><Icon name="ArrowLeft" :size="15"/>全部作品</button>
   <div class="asset-folder-heading">
    <h3 class="folder-current">{{currentFolderTitle}}</h3>
    <p class="asset-summary muted small">
     <span v-if="folder">{{currentAssets.length}} 个素材<template v-if="filtersActive&&currentFolderAll"> / 共 {{currentFolderAll.assets.length}} 个</template></span>
    </p>
   </div>
  </div>
  <div class="asset-toolbar">
   <div class="inline-search asset-search"><Icon name="Search" :size="16"/><input v-model="search" placeholder="搜索素材名称、来源、标签或授权说明" aria-label="搜索素材"></div>
   <div class="asset-filter-row">
    <label class="asset-filter"><span>类型</span><select v-model="typeFilter" aria-label="按类型筛选"><option value="ALL">全部类型</option><option value="IMAGE">图片</option><option value="VIDEO">视频</option><option value="AUDIO">音频</option><option value="DOCUMENT">文档</option></select></label>
    <label class="asset-filter"><span>标签</span><select v-model="tagFilter" aria-label="按标签筛选"><option value="">全部标签</option><option v-for="tag in tagOptions" :key="tag" :value="tag">{{tag}}</option></select></label>
    <label class="asset-filter"><span>授权</span><select v-model="rightsFilter" aria-label="按授权筛选"><option value="ALL">全部授权</option><option v-for="status in RIGHTS_STATUSES" :key="status" :value="status">{{rightsStatusNames[status]}}</option></select></label>
    <button v-if="filtersActive" type="button" class="btn asset-clear" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
   </div>
  </div>
  <div v-if="!folder" class="asset-summary muted small">
   <span>{{filteredFolders.length}} 个作品文件夹 · {{filteredTotal}} 个素材<template v-if="filtersActive">（已筛选）</template></span>
  </div>
  <template v-if="!folder">
   <div v-if="folderCards.length" class="folder-grid">
    <button v-for="card in folderCards" :key="card.group.id" type="button" class="folder-card" @click="openFolder(card.group.id)">
     <span :class="['folder-thumb',`kind-${card.kind.toLowerCase()}`]">
      <img v-if="card.preview&&card.kind==='IMAGE'" :src="card.preview?.fileRef" loading="lazy" alt="">
      <video v-else-if="card.preview&&card.kind==='VIDEO'" :src="(card.preview?.fileRef??'')+'#t=2'" muted playsinline preload="metadata"></video>
      <Icon v-else :name="card.icon" :size="32"/>
      <span v-if="card.preview&&card.kind==='VIDEO'" class="folder-play" aria-hidden="true"><Icon name="Play" :size="15"/></span>
     </span>
     <span class="folder-body">
      <span class="folder-title-row"><b>{{card.group.title}}</b><small>{{(card.size/1024/1024).toFixed(1)}} MB</small></span>
      <span class="folder-meta">{{card.group.assets.length}} 个素材</span>
      <span class="folder-preview"><Icon :name="card.icon" :size="13"/><span>{{card.preview?.name??'空文件夹'}}</span></span>
     </span>
    </button>
    <button type="button" class="upload-tile" @click="openUpload"><span class="upload-tile-icon" aria-hidden="true"><Icon name="Upload" :size="24"/></span><b>把素材放进来</b><span>图片、视频、音频或文档 · 最大 50MB</span></button>
   </div>
   <div v-else-if="filtersActive&&store.state.assets.length" class="empty-state small-empty asset-empty"><Icon name="FolderSearch" :size="30"/><h3>没有匹配的素材</h3><p>当前搜索或筛选条件下没有结果，清空筛选后再试。</p><button type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button></div>
   <div v-else class="empty-state asset-empty"><span class="asset-empty-icon"><Icon name="Images" :size="34"/></span><h2>个人素材库还是空的</h2><p>上传第一条素材，之后可以按类型、标签和授权状态筛选，也可跨作品复用。</p><button type="button" class="btn primary" :disabled="!serverReady||busy" @click="openUpload"><Icon name="Upload" :size="15"/>上传素材</button></div>
  </template>
  <template v-else>
   <div v-if="currentAssets.length" class="asset-grid">
    <article v-for="asset in currentAssets" :key="asset.id" class="asset-card">
     <button type="button" class="asset-card-main" :aria-label="'预览素材：'+asset.name" @click="view(asset)">
      <span class="asset-thumb">
       <img v-if="typeKind(asset)==='IMAGE'" :src="asset.fileRef" loading="lazy" alt="">
       <video v-else-if="typeKind(asset)==='VIDEO'" :src="asset.fileRef+'#t=6'" muted playsinline preload="metadata"></video>
       <span v-else class="asset-thumb-fallback"><Icon :name="typeKind(asset)==='AUDIO'?'AudioLines':'FileText'" :size="34"/></span>
       <span class="asset-open-hint" aria-hidden="true"><Icon name="Images" :size="14"/></span>
      </span>
      <span class="asset-card-title"><b>{{asset.name}}</b><small>{{(asset.size/1024/1024).toFixed(2)}} MB · {{asset.source}}</small></span>
     </button>
     <div class="asset-badges"><span :class="['badge',rightsStatusBadge(metaOf(asset).rightsStatus)]">{{rightsStatusNames[metaOf(asset).rightsStatus]}}</span><span v-for="tag in metaOf(asset).tags" :key="tag" class="asset-tag">{{tag}}</span><span v-if="asset.originAssetId" class="badge neutral">复用素材</span></div>
     <p v-if="metaOf(asset).rightsNote" class="asset-rights-note">{{metaOf(asset).rightsNote}}</p>
     <p v-if="reuseHint(asset)" class="asset-restricted-hint">{{reuseHint(asset)}}</p>
     <div class="asset-card-actions"><button type="button" class="btn" @click="view(asset)"><Icon name="Images" :size="13"/>预览</button><button type="button" class="btn" :disabled="!serverReady||busy" @click="openEdit(asset)"><Icon name="Pencil" :size="13"/>编辑</button><button type="button" class="btn" :disabled="!serverReady||busy||!!reuseBlock(asset)" :title="reuseBlock(asset)||'复用到其他作品'" @click="openReuse(asset)"><Icon name="ArrowUpRight" :size="13"/>复用</button></div>
    </article>
    <button type="button" class="upload-tile upload-tile-inline" :disabled="!serverReady||busy" @click="openUpload"><span class="upload-tile-icon" aria-hidden="true"><Icon name="Upload" :size="24"/></span><b>把素材放进来</b><span>会关联到当前选择的关联作品</span></button>
   </div>
   <div v-else class="empty-state small-empty asset-empty"><span class="asset-empty-icon"><Icon name="Images" :size="30"/></span><h3>没有匹配的素材</h3><p>{{filtersActive?'当前筛选条件下没有素材，清空筛选或返回全部作品。':'这个文件夹下还没有素材。'}}</p><button v-if="filtersActive" type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button></div>
  </template>
 </section>
 <Dialog :open="!!preview" :title="preview?.asset.name??'素材预览'" wide @close="closePreview">
  <template v-if="preview">
   <div class="asset-preview-frame">
    <img v-if="typeKind(preview.asset)==='IMAGE'" :src="preview.url" class="asset-preview" :alt="preview.asset.name">
    <video v-else-if="typeKind(preview.asset)==='VIDEO'" :src="preview.url" controls playsinline class="asset-preview"/>
    <audio v-else-if="typeKind(preview.asset)==='AUDIO'" :src="preview.url" controls class="asset-preview-audio"/>
    <p v-else class="muted asset-preview-doc">此文件可下载到本机查看。</p>
   </div>
   <div class="preview-meta"><span :class="['badge',rightsStatusBadge(previewMeta?.rightsStatus ?? 'PENDING')]">{{rightsStatusNames[previewMeta?.rightsStatus ?? 'PENDING']}}</span><span v-for="tag in (previewMeta?.tags ?? [])" :key="tag" class="asset-tag">{{tag}}</span><span v-if="preview.asset.originAssetId" class="badge neutral">复用素材</span></div>
   <p v-if="previewMeta?.rightsNote" class="preview-note">授权用途说明：{{previewMeta.rightsNote}}</p>
   <p v-if="preview.asset.originAssetId" class="preview-origin">根素材：{{preview.asset.originAssetId}}</p>
   <div class="preview-actions"><a :href="preview.url" :download="preview.asset.name" class="btn primary preview-download"><Icon name="Download" :size="16"/>下载原件</a></div>
  </template>
 </Dialog>
 <AssetMetadataDialog :open="editOpen" :asset="editingAsset" :saving="busy" :error="editError" @close="closeEdit" @save="saveMetadata"/>
 <AssetReuseDialog :open="reuseOpen" :asset="reusingAsset" :projects="store.state.projects" :assets="store.state.assets" :blocked-reason="reusingAsset?reuseBlock(reusingAsset):''" :saving="busy" :error="reuseError" @close="closeReuse" @confirm="confirmReuse"/>
</div>
</template>
<style scoped>
.asset-library{--al-ink:var(--ink,#18213D);--al-muted:var(--muted,#596781);--al-line:var(--line,#DFE5F0);--al-accent:var(--accent,#5146E5);--al-soft:var(--soft,#EEEDFF);min-width:0;max-width:100%;color:var(--al-ink)}
.asset-files{min-width:0;max-width:100%}
.asset-section-divider{display:flex;align-items:center;gap:12px;margin:4px 0 18px;color:#39455F;font-size:16px;font-weight:650;letter-spacing:-.01em;line-height:1.4}
.asset-section-divider::before,.asset-section-divider::after{content:"";height:1px;background:var(--al-line);flex:1}
.asset-storage{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 14px;padding:11px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#fff;color:var(--al-muted);font-size:13px;line-height:1.65}
.asset-storage-icon{display:grid;place-items:center;width:32px;height:32px;flex:none;border-radius:9px;background:var(--al-soft);color:var(--al-accent)}
.asset-storage-icon svg{margin-top:0;color:var(--al-accent)}
.asset-storage-copy{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}
.asset-project-link{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 1 auto;min-width:0;font-size:12px;font-weight:600;color:#3B4760;white-space:nowrap}
.asset-project-link select{width:auto;min-width:130px;max-width:220px;min-height:36px;margin:0;padding:6px 28px 6px 10px;border:1px solid var(--al-line);border-radius:9px;background:#fff;color:var(--al-ink);font:inherit;font-size:13px;font-weight:500}
.asset-project-link select:focus-visible{outline:none;border-color:var(--al-accent);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.asset-folder-head{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap;margin:0 0 14px;min-width:0}
.asset-back{flex:none}
.asset-folder-heading{flex:1 1 220px;min-width:0}
.asset-folder-heading .folder-current{margin:0;font-size:22px;font-weight:650;line-height:1.35;letter-spacing:-.015em;color:var(--al-ink);overflow-wrap:anywhere}
.asset-folder-heading .asset-summary{margin:4px 0 0}
.asset-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;padding:10px 12px;border:1px solid #E6EAF3;border-radius:12px;background:#fff;min-width:0}
.asset-toolbar .asset-search{display:flex;align-items:center;gap:8px;flex:1 1 240px;width:auto;min-width:180px;min-height:40px;padding:0 11px;border:1px solid var(--al-line);border-radius:10px;background:#F8F9FC;color:#7B859C;transition:border-color .15s,background .15s,box-shadow .15s}
.asset-toolbar .asset-search:focus-within{border-color:var(--al-accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.13);color:var(--al-accent)}
.asset-toolbar .asset-search input{flex:1;min-width:0;width:100%;min-height:36px;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:var(--al-ink);font:inherit;font-size:14px;line-height:1.45;outline:none;box-shadow:none}
.asset-toolbar .asset-search input::placeholder{color:#858FA4}
.asset-filter-row{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0}
.asset-filter{display:flex;align-items:center;gap:6px;min-width:0;margin:0;font-size:12px;font-weight:600;color:#66728A;white-space:nowrap}
.asset-filter select{width:auto;min-width:104px;max-width:170px;min-height:38px;margin:0;padding:6px 26px 6px 9px;border:1px solid var(--al-line);border-radius:9px;background:#fff;color:var(--al-ink);font:inherit;font-size:13px;font-weight:500}
.asset-filter select:focus-visible{outline:none;border-color:var(--al-accent);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.asset-library .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid var(--al-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.asset-library .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.asset-library .btn:focus-visible{outline:2px solid var(--al-accent);outline-offset:2px}
.asset-library .btn.primary{border-color:var(--al-accent);background:var(--al-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.asset-library .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.asset-library .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.asset-clear{min-height:40px!important}
.asset-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 14px;font-size:13px;line-height:1.6;color:var(--al-muted)}
.folder-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,252px),1fr));gap:16px;align-items:stretch;min-width:0}
.folder-card{display:flex;flex-direction:column;min-width:0;padding:0;overflow:hidden;border:1px solid var(--al-line);border-radius:14px;background:#fff;color:var(--al-ink);text-align:left;cursor:pointer;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .16s,box-shadow .16s,transform .16s;appearance:none;-webkit-appearance:none}
.folder-card:hover{border-color:#C3BEF5;box-shadow:0 10px 24px rgba(24,33,61,.09);transform:translateY(-2px)}
.folder-card:focus-visible{outline:2px solid var(--al-accent);outline-offset:2px}
.folder-thumb{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:16/9;min-height:132px;overflow:hidden;background:#EEF1F8;color:#7B86A0}
.folder-thumb.kind-image{background:#E9EDF6}
.folder-thumb.kind-video{background:#141C33;color:#DDE4F5}
.folder-thumb.kind-audio{background:#E8F5F0;color:var(--green,#08775D)}
.folder-thumb img,.folder-thumb video{display:block;width:100%;height:100%;object-fit:cover}
.folder-play{position:absolute;right:10px;bottom:10px;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:rgba(24,33,61,.82);color:#fff;backdrop-filter:blur(4px)}
.folder-body{display:flex;flex-direction:column;gap:5px;min-width:0;padding:13px 14px 14px}
.folder-title-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;min-width:0}
.folder-title-row b{font-size:15px;font-weight:650;line-height:1.45;color:var(--al-ink);overflow-wrap:anywhere;min-width:0}
.folder-title-row small{flex:none;font-size:12px;line-height:1.5;color:#7B859A;white-space:nowrap;font-variant-numeric:tabular-nums}
.folder-meta{font-size:12px;line-height:1.5;color:var(--al-muted)}
.folder-preview{display:flex;align-items:center;gap:6px;min-width:0;padding-top:8px;border-top:1px solid #EEF1F6;font-size:12px;line-height:1.5;color:#6F7B93}
.folder-preview>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.upload-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-width:0;min-height:214px;padding:20px 16px;border:1px dashed #C8D0E2;border-radius:14px;background:#F8F9FC;color:#5B6780;text-align:center;cursor:pointer;box-sizing:border-box;transition:border-color .15s,background .15s}
.upload-tile:hover:not(:disabled){border-color:var(--al-accent);background:#F7F6FF}
.upload-tile:focus-visible{outline:2px solid var(--al-accent);outline-offset:2px}
.upload-tile:disabled{opacity:.5;cursor:not-allowed}
.upload-tile-icon{display:grid;place-items:center;width:46px;height:46px;border-radius:13px;background:var(--al-soft);color:var(--al-accent)}
.upload-tile b{font-size:14px;font-weight:650;line-height:1.45;color:#2D3A56}
.upload-tile span:not(.upload-tile-icon){font-size:12px;line-height:1.6;color:#7A859B;overflow-wrap:anywhere}
.upload-tile-inline{min-height:260px}
.asset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,232px),1fr));gap:16px;align-items:stretch;min-width:0}
.asset-card{display:flex;flex-direction:column;align-items:stretch;gap:9px;min-width:0;padding:10px 10px 12px;border:1px solid var(--al-line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);text-align:left;transition:border-color .15s,box-shadow .15s}
.asset-card:hover{border-color:#BFC8DD;box-shadow:0 14px 28px -22px rgba(24,33,61,.4)}
.asset-card-main{display:flex;flex-direction:column;align-items:stretch;gap:9px;width:100%;min-width:0;padding:0;border:0;border-radius:10px;background:transparent;color:inherit;text-align:left;cursor:pointer}
.asset-card-main:focus-visible{outline:2px solid var(--al-accent);outline-offset:2px}
.asset-thumb{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:4/3;overflow:hidden;border-radius:10px;background:#EEF1F8;color:#7D88A0}
.asset-thumb img,.asset-thumb video{display:block;width:100%;height:100%;object-fit:cover}
.asset-thumb-fallback{display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%;height:100%;color:#8993A9}
.asset-open-hint{position:absolute;right:8px;bottom:8px;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:rgba(24,33,61,.76);color:#fff;opacity:0;transform:translateY(2px);transition:opacity .15s,transform .15s;pointer-events:none}
.asset-card-main:hover .asset-open-hint,.asset-card-main:focus-visible .asset-open-hint{opacity:1;transform:none}
.asset-card-title{display:flex;flex-direction:column;gap:3px;min-width:0}
.asset-card-title b{display:-webkit-box;font-size:14px;font-weight:650;line-height:1.45;color:var(--al-ink);overflow-wrap:anywhere;white-space:normal;text-overflow:clip;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.asset-card-title small{display:-webkit-box;font-size:12px;line-height:1.55;color:#78839A;overflow-wrap:anywhere;white-space:normal;text-overflow:clip;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.asset-card-main:hover .asset-card-title b{color:var(--al-accent)}
.asset-badges{display:flex;flex-wrap:wrap;gap:5px;align-items:center;min-width:0}
.asset-badges .badge{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.asset-tag{max-width:100%;padding:3px 8px;border-radius:6px;background:#F0F2F7;color:#5F6B83;font-size:12px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asset-rights-note{margin:0;font-size:12px;line-height:1.65;color:#68748B;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.asset-restricted-hint{margin:0;font-size:12px;line-height:1.6;color:#8B5B22;overflow-wrap:anywhere}
.asset-card-actions{display:flex;gap:6px;flex-wrap:wrap;width:100%;margin-top:auto;padding-top:2px}
.asset-card-actions .btn{flex:1 1 auto;min-height:36px!important;padding:0 9px!important;font-size:13px!important}
.asset-card-actions .btn:last-child{color:#3E447C}
.asset-empty{padding:40px 20px;margin:0;border:1px dashed #CFD7E7;border-radius:14px;background:#F8F9FC;color:#7C87A0}
.asset-empty h2{font-size:19px;line-height:1.4;color:var(--al-ink);margin:0}
.asset-empty h3{font-size:17px;line-height:1.4;color:var(--al-ink);margin:0}
.asset-empty p{font-size:13px;line-height:1.7;color:var(--al-muted);max-width:40ch;margin:0}
.asset-empty-icon{display:grid;place-items:center;width:58px;height:58px;border-radius:16px;background:var(--al-soft);color:var(--al-accent)}
.asset-empty .btn{margin-top:4px}
.asset-preview-frame{display:flex;align-items:center;justify-content:center;width:100%;min-height:180px;max-height:58vh;margin-bottom:14px;padding:12px;overflow:hidden;border-radius:12px;background:#111A31;color:#E7ECF9}
.asset-preview{display:block;width:100%;max-width:100%;max-height:54vh;margin:0;object-fit:contain;border-radius:6px;background:transparent}
.asset-preview-frame audio.asset-preview-audio{width:100%;height:42px;color-scheme:dark}
.asset-preview-doc{margin:0;padding:20px;color:#C2CCE0!important;font-size:13px;text-align:center}
.preview-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:12px}
.preview-meta .badge{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.preview-meta .asset-tag{font-size:12px}
.preview-note,.preview-origin{margin:0 0 10px;font-size:13px;line-height:1.75;color:#5A6680;overflow-wrap:anywhere}
.preview-origin{padding:9px 11px;border-radius:9px;background:#F7F8FC;border:1px solid #E8ECF4;color:#6B768D;font-size:12px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.preview-actions{display:flex;justify-content:flex-end;margin-top:14px}
@media(max-width:900px){
 .asset-card-actions .btn{flex:1 1 28%}
}
@media(max-width:700px){
 .asset-storage{align-items:flex-start;padding:12px}
 .asset-project-link{width:100%;margin-left:0;flex-wrap:wrap;white-space:normal}
 .asset-project-link select{flex:1 1 140px;width:100%;max-width:none;min-height:44px}
 .asset-folder-head{align-items:stretch;flex-direction:column;gap:10px}
 .asset-folder-heading .folder-current{font-size:20px}
 .asset-toolbar{align-items:stretch;flex-direction:column;padding:10px}
 .asset-toolbar .asset-search{flex:1 1 auto;width:100%;min-width:0;min-height:44px}
 .asset-toolbar .asset-search input{min-height:40px;font-size:16px}
 .asset-filter-row{display:grid;grid-template-columns:minmax(0,1fr);width:100%;gap:8px}
 .asset-filter{justify-content:space-between;width:100%}
 .asset-filter select{flex:1;min-width:0;max-width:none;min-height:44px;font-size:14px}
 .asset-clear{width:100%;min-height:44px!important}
 .asset-back{min-height:44px}
 .asset-card-actions .btn{min-height:44px!important}
 .folder-grid,.asset-grid{grid-template-columns:minmax(0,1fr);gap:12px}
 .upload-tile,.upload-tile-inline{min-height:128px;padding:16px}
 .asset-preview-frame{min-height:140px;padding:8px}
}
@media(max-width:420px){
 .asset-section-divider{font-size:15px;gap:9px;margin-bottom:14px}
 .asset-folder-heading .folder-current{font-size:19px}
 .asset-empty{padding:30px 14px}
 .asset-card-actions .btn{flex:1 1 100%;min-height:40px!important}
 .preview-actions .btn{width:100%;min-height:44px}
}
@media(prefers-reduced-motion:reduce){
 .folder-card,.asset-card-main .asset-open-hint,.asset-toolbar .asset-search,.asset-library .btn,.upload-tile{transition:none}
 .folder-card:hover{transform:none}
}
</style>
