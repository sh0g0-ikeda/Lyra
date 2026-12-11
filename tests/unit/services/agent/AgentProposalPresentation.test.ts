import { describe, expect, it } from 'vitest';
import { publicAgentProposal } from '../../../../src/services/agent/AgentApplicationService.js';
import { parseAgentCommand } from '../../../../src/domain/agent/AgentCommand.js';
import type { AgentProposalRecord } from '../../../../src/services/agent/AgentRepository.js';
const id='11111111-1111-4111-8111-111111111111';
function proposal(evidence: boolean): AgentProposalRecord {
 const command=parseAgentCommand({operation:'update_story',target_id:id,payload:{layer:'episode',
  fields:{story_input_mode:'full',story_full_draft:'タイトル：図書館の約束\n登場人物\n・愛　黒髪の少女。'},
  ...(evidence?{story_setup:{characters:[{name:'愛',name_quote:'愛',entity_type:'character',appearance:[{field:'hair.color',value:'黒髪',quote:'愛　黒髪の少女。'}]}]}}:{})}});
 return {id,runId:id,version:1,digest:'a'.repeat(64),status:'pending',summary:'脚本を入力',impact:'本文を更新',
 outsideScope:false,amountCredits:0,createdAt:new Date(0),expiresAt:new Date(10000),items:[{
 id,proposalId:id,ordinal:1,operation:'update_story',targetType:'episode',targetId:id,baseRevision:'episode:1',
 label:'脚本を入力',beforeSummary:'旧本文',afterSummary:JSON.stringify(command.payload),amountCredits:0,dependsOn:[],
 command:{approved_command:command,before_values:{story_full_draft:'旧本文'}}}]};
}
describe('脚本入力の確認表示',()=>{
 it('内部の根拠データを見せず、確認する脚本本文と署名を保つ',()=>{
  const stored=proposal(true), output=publicAgentProposal(stored);
  expect(JSON.stringify(output)).not.toContain('story_setup');
  expect(output.changes[0]?.change_details).toContain('図書館の約束');
  expect(output.changes[0]?.after_summary).toContain('図書館の約束');
  expect(output.digest).toBe(stored.digest);
  expect(JSON.stringify(stored)).toContain('story_setup');
 });
 it('内部根拠のない配布済み提案の表示はそのまま保つ',()=>{
  const stored=proposal(false);
  expect(publicAgentProposal(stored).changes[0]?.after_summary).toBe(stored.items[0]?.afterSummary);
 });
});
