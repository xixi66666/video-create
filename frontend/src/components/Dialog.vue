<script setup lang="ts">
import {nextTick,onMounted,ref,useId,watch} from 'vue'
import Icon from './Icon.vue'
const props=defineProps<{open:boolean;title:string;wide?:boolean}>()
const emit=defineEmits<{close:[]}>()
const dialog=ref<HTMLDialogElement>()
const titleId=useId()
async function sync(){
  await nextTick()
  const el=dialog.value
  if(!el)return
  if(props.open&&!el.open){
    el.showModal()
    const autofocus=el.querySelector<HTMLElement>('[autofocus]')
    if(autofocus&&document.activeElement!==autofocus)autofocus.focus({preventScroll:true})
  }else if(!props.open&&el.open){
    el.close()
  }
}
watch(()=>props.open,sync)
onMounted(sync)
</script>
<template>
  <dialog ref="dialog" :class="['dialog',{'dialog-wide':wide}]" :aria-labelledby="titleId" @close="emit('close')" @click="e=>{if(e.target===dialog)emit('close')}">
    <div class="dialog-header">
      <h2 :id="titleId">{{title}}</h2>
      <button type="button" class="icon-btn dialog-close" aria-label="关闭" @click="emit('close')"><Icon name="X"/></button>
    </div>
    <div class="dialog-content"><slot/></div>
  </dialog>
</template>
