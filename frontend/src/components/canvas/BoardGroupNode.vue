<script setup lang="ts">
import {Layers} from 'lucide-vue-next'

defineProps<{name:string;count:number;selected:boolean}>()
</script>

<template>
 <div :class="['board-group-shell',{selected}]" aria-hidden="true">
  <span class="board-group-tag">
   <Layers :size="12"/>
   <span class="board-group-name">{{name}}</span>
   <small>{{count}} 张</small>
  </span>
 </div>
</template>

<style scoped>
.board-group-shell{position:relative;width:100%;height:100%;border:1px dashed rgba(164,169,182,.42);border-radius:16px;background:rgba(27,29,35,.5);transition:border-color .15s,background .15s}
.board-group-shell.selected{border-color:rgba(98,230,209,.62);background:rgba(98,230,209,.055)}
.board-group-tag{position:absolute;left:12px;top:7px;display:inline-flex;align-items:center;gap:5px;max-width:calc(100% - 24px);color:#a4a9b6;font-size:11px;font-weight:600;line-height:18px;letter-spacing:.02em;pointer-events:none}
.board-group-tag svg{flex:none;opacity:.8}
.board-group-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.board-group-tag small{flex:none;color:#7f8593;font-size:10px;font-weight:500}
.board-group-shell.selected .board-group-tag{color:#9ff5e7}
</style>
