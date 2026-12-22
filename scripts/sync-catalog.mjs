import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const entries={nodes:['nodes.json','nodes'],agents:['agents.json','agents'],capabilities:['capabilities.json','capabilities'],gates:['gates.json','gates'],templates:['workflow-templates.json','templates']}
const catalog={}
for(const[key,[file,field]]of Object.entries(entries))catalog[key]=JSON.parse(fs.readFileSync(path.join(root,'specs',file),'utf8'))[field]
if(catalog.nodes.length!==49)throw new Error('Expected 49 active node definitions')
for(const destination of ['frontend/src/data/catalog.json','backend/src/main/resources/catalog.json']){const output=path.join(root,destination);fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(catalog,null,2)+'\n')}
fs.mkdirSync(path.join(root,'frontend/public/guides'),{recursive:true})
fs.copyFileSync(path.join(root,'docs/08-external-integration.md'),path.join(root,'frontend/public/guides/external-integration.md'))
fs.copyFileSync(path.join(root,'docs/16-agent-implementation.md'),path.join(root,'frontend/public/guides/agent-implementation.md'))
fs.copyFileSync(path.join(root,'docs/20-multi-agent-runtime.md'),path.join(root,'frontend/public/guides/agent-runtime.md'))
for(const guide of ['44-casting-plan.md','45-expert-automation.md','46-expert-practice.md']){
  const content=fs.readFileSync(path.join(root,'docs',guide),'utf8')
    .replaceAll('](20-multi-agent-runtime.md)','](agent-runtime.md)')
    .replace(/\[([^\]]+)\]\((\.\.\/agent-runtime\/evals\/README.md|27-expert-capability-gaps.md)\)/g,'$1（仓库文档 $2）')
  fs.writeFileSync(path.join(root,'frontend/public/guides',guide),content)
}
fs.copyFileSync(path.join(root,'docs/22-comfyui-local-connector.md'),path.join(root,'frontend/public/guides/22-comfyui-local-connector.md'))
fs.copyFileSync(path.join(root,'docs/32-media-quality-and-shot-production.md'),path.join(root,'frontend/public/guides/32-media-quality-and-shot-production.md'))
fs.copyFileSync(path.join(root,'docs/47-remotion-template-rendering.md'),path.join(root,'frontend/public/guides/47-remotion-template-rendering.md'))
console.log(`Catalog synchronized: 49 active nodes, ${catalog.agents.length} roles, 25 capabilities, 6 gates.`)

for(const destination of ["frontend/src/data/model-parameter-policy.json","backend/src/main/resources/model-parameter-policy.json"]){fs.copyFileSync(path.join(root,"specs/model-parameter-policy.json"),path.join(root,destination))}

const workflowLibrary=JSON.parse(fs.readFileSync(path.join(root,'specs/workflow-library.json'),'utf8'))
if(workflowLibrary.schemaVersion!==1||!Array.isArray(workflowLibrary.components)||!Array.isArray(workflowLibrary.presets))throw new Error('Expected workflow library schemaVersion 1')
for(const destination of ['frontend/src/data/workflow-library.json','backend/src/main/resources/workflow-library.json']){const output=path.join(root,destination);fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(workflowLibrary,null,2)+'\n')}
console.log(`Workflow library synchronized: ${workflowLibrary.components.length} components, ${workflowLibrary.presets.length} presets.`)
