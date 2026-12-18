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
const folderPreview=(assets:Asset[])=>assets.find(asset=>assetTypeKind(asset)==='VIDEO')??assets[0]
const folderIcon=(asset?:Asset):string=>!asset?'FileText':assetTypeKind(asset)==='IMAGE'?'Image':assetTypeKind(asset)==='VIDEO'?'Film':assetTypeKind(asset)==='AUDIO'?'AudioLines':'FileText'
const typeKind=(asset:Asset):AssetTypeKind=>assetTypeKind(asset)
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
 <div class="asset-section-divider" role="separator"><span>素材文件与跨作品复用</span></div>
 <input type="file" ref="assetInput" hidden @change="upload">
 <div class="info-strip"><Icon name="HardDrive"/><span>{{serverReady?'素材原件与元数据保存在远端 MySQL 数据库':'远端数据库未连接，不能上传或修改素材；不会改用浏览器本地存储'}}。请保存来源与使用授权，并单独备份数据库。</span><label class="asset-project-link">上传时关联作品<select v-model="libraryProjectId" :disabled="!serverReady"><option value="">不关联</option><option v-for="p in store.actualProjects" :key="p.id" :value="p.id">{{p.title}}</option></select></label></div>
 <div class="asset-toolbar">
  <div class="asset-toolbar-main">
   <button v-if="folder" type="button" class="btn" @click="backToFolders"><Icon name="ArrowLeft" :size="15"/>全部作品</button>
   <strong v-if="folder" class="folder-current">{{currentFolderTitle}}</strong>
   <div class="inline-search"><Icon name="Search" :size="15"/><input v-model="search" placeholder="搜索素材名称、来源、标签或授权说明" aria-label="搜索素材"></div>
  </div>
  <div class="asset-filter-row">
   <label class="asset-filter"><span>类型</span><select v-model="typeFilter" aria-label="按类型筛选"><option value="ALL">全部类型</option><option value="IMAGE">图片</option><option value="VIDEO">视频</option><option value="AUDIO">音频</option><option value="DOCUMENT">文档</option></select></label>
   <label class="asset-filter"><span>标签</span><select v-model="tagFilter" aria-label="按标签筛选"><option value="">全部标签</option><option v-for="tag in tagOptions" :key="tag" :value="tag">{{tag}}</option></select></label>
   <label class="asset-filter"><span>授权</span><select v-model="rightsFilter" aria-label="按授权筛选"><option value="ALL">全部授权</option><option v-for="status in RIGHTS_STATUSES" :key="status" :value="status">{{rightsStatusNames[status]}}</option></select></label>
   <button v-if="filtersActive" type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
  </div>
 </div>
 <div class="asset-summary muted small">
  <span v-if="folder">{{currentAssets.length}} 个素材<template v-if="filtersActive&&currentFolderAll"> / 共 {{currentFolderAll.assets.length}} 个</template></span>
  <span v-else>{{filteredFolders.length}} 个作品文件夹 · {{filteredTotal}} 个素材<template v-if="filtersActive">（已筛选）</template></span>
 </div>
 <template v-if="!folder">
  <div v-if="filteredFolders.length" class="folder-grid">
   <button v-for="g in filteredFolders" :key="g.id" type="button" class="folder-card" @click="openFolder(g.id)"><span class="folder-top"><Icon name="FolderOpen" :size="30"/><small>{{(folderSize(g.assets)/1024/1024).toFixed(1)}} MB</small></span><b>{{g.title}}</b><small>{{g.assets.length}} 个素材</small><span class="folder-preview"><Icon :name="folderIcon(folderPreview(g.assets))" :size="13"/>{{folderPreview(g.assets)?.name??'空文件夹'}}</span></button>
   <button type="button" class="upload-tile" @click="openUpload"><Icon name="Upload" :size="28"/><b>把素材放进来</b><span>图片、视频、音频或文档 · 最大 50MB</span></button>
  </div>
  <div v-else-if="filtersActive&&store.state.assets.length" class="empty-state small-empty"><Icon name="FolderSearch" :size="30"/><h3>没有匹配的素材</h3><p>当前搜索或筛选条件下没有结果，清空筛选后再试。</p><button type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button></div>
  <div v-else class="empty-state"><Icon name="Images" :size="38"/><h2>个人素材库还是空的</h2><p>上传第一条素材，之后可以按类型、标签和授权状态筛选，也可跨作品复用。</p><button type="button" class="btn primary" :disabled="!serverReady||busy" @click="openUpload"><Icon name="Upload" :size="15"/>上传素材</button></div>
 </template>
 <template v-else>
  <div v-if="currentAssets.length" class="asset-grid">
   <article v-for="asset in currentAssets" :key="asset.id" class="asset-card">
    <button type="button" class="asset-card-main" :aria-label="'预览素材：'+asset.name" @click="view(asset)"><span class="asset-thumb"><img v-if="typeKind(asset)==='IMAGE'" :src="asset.fileRef" loading="lazy" alt=""><video v-else-if="typeKind(asset)==='VIDEO'" :src="asset.fileRef+'#t=6'" muted playsinline preload="metadata"></video><Icon v-else :name="typeKind(asset)==='AUDIO'?'AudioLines':'FileText'" :size="32"/></span><b>{{asset.name}}</b></button>
    <small>{{(asset.size/1024/1024).toFixed(2)}} MB · {{asset.source}}</small>
    <div class="asset-badges"><span :class="['badge',rightsStatusBadge(metaOf(asset).rightsStatus)]">{{rightsStatusNames[metaOf(asset).rightsStatus]}}</span><span v-for="tag in metaOf(asset).tags" :key="tag" class="asset-tag">{{tag}}</span><span v-if="asset.originAssetId" class="badge neutral">复用素材</span></div>
    <p v-if="metaOf(asset).rightsNote" class="asset-rights-note">{{metaOf(asset).rightsNote}}</p>
    <p v-if="reuseHint(asset)" class="asset-restricted-hint">{{reuseHint(asset)}}</p>
    <div class="asset-card-actions"><button type="button" class="btn" @click="view(asset)"><Icon name="Images" :size="13"/>预览</button><button type="button" class="btn" :disabled="!serverReady||busy" @click="openEdit(asset)"><Icon name="Pencil" :size="13"/>编辑</button><button type="button" class="btn" :disabled="!serverReady||busy||!!reuseBlock(asset)" :title="reuseBlock(asset)||'复用到其他作品'" @click="openReuse(asset)"><Icon name="ArrowUpRight" :size="13"/>复用</button></div>
   </article>
   <button type="button" class="upload-tile" :disabled="!serverReady||busy" @click="openUpload"><Icon name="Upload" :size="28"/><b>把素材放进来</b><span>会关联到当前选择的关联作品</span></button>
  </div>
  <div v-else class="empty-state small-empty"><Icon name="Images" :size="30"/><h3>没有匹配的素材</h3><p>{{filtersActive?'当前筛选条件下没有素材，清空筛选或返回全部作品。':'这个文件夹下还没有素材。'}}</p><button v-if="filtersActive" type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button></div>
 </template>
 <Dialog :open="!!preview" :title="preview?.asset.name??'素材预览'" wide @close="closePreview"><template v-if="preview"><img v-if="typeKind(preview.asset)==='IMAGE'" :src="preview.url" class="asset-preview" :alt="preview.asset.name"><video v-else-if="typeKind(preview.asset)==='VIDEO'" :src="preview.url" controls class="asset-preview"/><audio v-else-if="typeKind(preview.asset)==='AUDIO'" :src="preview.url" controls/><p v-else class="muted">此文件可下载到本机查看。</p><div class="preview-meta"><span :class="['badge',rightsStatusBadge(previewMeta?.rightsStatus ?? 'PENDING')]">{{rightsStatusNames[previewMeta?.rightsStatus ?? 'PENDING']}}</span><span v-for="tag in (previewMeta?.tags ?? [])" :key="tag" class="asset-tag">{{tag}}</span><span v-if="preview.asset.originAssetId" class="badge neutral">复用素材</span></div><p v-if="previewMeta?.rightsNote" class="preview-note">授权用途说明：{{previewMeta.rightsNote}}</p><p v-if="preview.asset.originAssetId" class="preview-origin">根素材：{{preview.asset.originAssetId}}</p><a :href="preview.url" :download="preview.asset.name" class="btn"><Icon name="Download" :size="16"/>下载原件</a></template></Dialog>
 <AssetMetadataDialog :open="editOpen" :asset="editingAsset" :saving="busy" :error="editError" @close="closeEdit" @save="saveMetadata"/>
 <AssetReuseDialog :open="reuseOpen" :asset="reusingAsset" :projects="store.state.projects" :assets="store.state.assets" :blocked-reason="reusingAsset?reuseBlock(reusingAsset):''" :saving="busy" :error="reuseError" @close="closeReuse" @confirm="confirmReuse"/>
</div>
</template>
<style scoped>
.asset-section-divider{display:flex;align-items:center;gap:12px;margin:2px 0 18px;color:#7c8575;font-size:11px;font-weight:500;letter-spacing:.02em}
.asset-section-divider::before,.asset-section-divider::after{content:'';height:1px;background:var(--line);flex:1}
.asset-toolbar{display:flex;flex-direction:column;gap:10px;margin-bottom:10px}
.asset-toolbar-main{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.asset-toolbar-main .inline-search{flex:1 1 220px;width:auto;min-width:180px}
.asset-filter-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.asset-filter{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--muted);white-space:nowrap}
.asset-filter select{width:auto;min-width:118px;min-height:34px;padding:6px 26px 6px 9px;font-size:11px}
.asset-summary{display:block;margin-bottom:14px}
.folder-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
.folder-card{display:flex;flex-direction:column;gap:8px;text-align:left;padding:18px;border:1px solid #e6e4df;border-radius:12px;background:#fff;cursor:pointer;transition:transform .18s,border-color .18s,box-shadow .18s}
.folder-card:hover{transform:translateY(-2px);border-color:#b9c3b2;box-shadow:0 10px 24px -18px rgba(0,0,0,.5)}
.folder-card b{font-size:15px;line-height:1.45;color:#232b23;overflow-wrap:anywhere}
.folder-card small{font-size:12px;color:#7c8575}
.folder-top{display:flex;align-items:center;justify-content:space-between;color:#6f7d63}
.folder-preview{display:flex;align-items:center;gap:6px;font-size:11px;color:#98a091;padding-top:10px;border-top:1px dashed #ecebe5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.folder-current{font-size:14px;color:#2c352b;overflow-wrap:anywhere}
.asset-card{align-items:stretch;gap:8px;min-width:0}
.asset-card-main{display:flex;flex-direction:column;align-items:flex-start;gap:9px;width:100%;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer}
.asset-card-main:hover b{color:var(--accent)}
.asset-thumb{width:100%;height:100px;display:flex;align-items:center;justify-content:center;background:#f2f3f8;color:#949bb5;border-radius:7px;overflow:hidden}
.asset-thumb img,.asset-thumb video{width:100%;height:100%;object-fit:cover;display:block}
.asset-badges{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.asset-tag{font-size:9px;padding:2px 6px;border-radius:4px;background:#f0f1f6;color:#61687a;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.asset-rights-note{margin:0;font-size:10px;line-height:1.6;color:#7c8575;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.asset-restricted-hint{margin:0;font-size:9px;line-height:1.5;color:#926e38}
.asset-card-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:4px;width:100%}
.asset-card-actions .btn{flex:1 1 auto;min-height:32px;padding:7px 9px;font-size:10px;gap:5px}
.preview-meta{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:12px}
.preview-note,.preview-origin{margin:0 0 10px;font-size:11px;line-height:1.8;color:#606b81;overflow-wrap:anywhere}
.preview-origin{color:var(--muted);font-size:10px}
@media(max-width:700px){
 .asset-toolbar-main,.asset-filter-row{align-items:stretch;flex-direction:column}
 .asset-toolbar-main .inline-search,.asset-filter{width:100%;min-width:0}
 .asset-filter{justify-content:space-between}
 .asset-filter select{flex:1;min-width:0}
 .asset-grid{grid-template-columns:1fr}
 .asset-card-actions .btn{flex:1 1 30%}
 .folder-grid{grid-template-columns:1fr}
}
@media(max-width:940px) and (min-width:701px){.asset-grid{grid-template-columns:repeat(2,1fr)}}
</style>
