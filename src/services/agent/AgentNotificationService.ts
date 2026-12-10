import type { PostgresAgentNotificationRepository, AgentNotificationDelivery } from '../../repositories/AgentNotificationRepository.js';
import type { PushTokenCipherPort } from '../notification/PushTokenCipher.js';
import { PushProviderError, type NativePushProviderPort } from '../notification/NativePushProvider.js';

const MAX_ATTEMPTS = 5;
const BASE_RETRY_MS = 60_000;

export interface AgentNotificationDispatchResult {claimed:number;sent:number;retried:number;dead:number;stale:number}

export class AgentNotificationService {
  public constructor(
    private readonly repository:PostgresAgentNotificationRepository,
    private readonly cipher:Pick<PushTokenCipherPort,'decrypt'>,
    private readonly provider:NativePushProviderPort,
    private readonly now:()=>Date=()=>new Date(),
  ){}
  public captureRun(runId:string){return this.repository.captureRun(runId)}
  public recoverMissing(limit:number):Promise<number>{return this.repository.recoverMissing(limit);}
  public async dispatchPending(limit=3):Promise<AgentNotificationDispatchResult>{
    const deliveries=await this.repository.claimPending(limit);const result={claimed:deliveries.length,sent:0,retried:0,dead:0,stale:0};
    for(const delivery of deliveries){const outcome=await this.dispatchOne(delivery);result[outcome]+=1;}return result;
  }
  private async dispatchOne(delivery:AgentNotificationDelivery):Promise<'sent'|'retried'|'dead'|'stale'>{
    if(!await this.repository.isCurrent(delivery.deliveryId,delivery.leaseToken))return'stale';
    let deviceToken:string;try{deviceToken=await this.cipher.decrypt({ciphertext:delivery.tokenCiphertext,keyId:delivery.encryptionKeyId});}
    catch{return await this.repository.markDead(delivery.deliveryId,delivery.leaseToken,'token_decryption_failed')?'dead':'stale';}
    const content=notificationContent(delivery);
    try{if(!await this.repository.isCurrent(delivery.deliveryId,delivery.leaseToken))return'stale';
      const sent=await this.provider.send({platform:delivery.platform,deviceToken,title:content.title,body:content.body,
        data:{target_tab:'AgentChat',organization_id:delivery.organizationId,work_id:delivery.workId,
          agent_chat_id:delivery.chatId,agent_run_id:delivery.runId,event:delivery.event}});
      if(sent.outcome==='invalid_token'){const dead=await this.repository.markDead(delivery.deliveryId,delivery.leaseToken,'invalid_token');
        if(!dead)return'stale';await this.repository.deletePushToken(delivery.pushTokenId);return'dead';}
      return await this.repository.markSent(delivery.deliveryId,delivery.leaseToken)?'sent':'stale';
    }catch(error){const retryable=!(error instanceof PushProviderError)||error.retryable;
      const code=error instanceof PushProviderError?error.code:'provider_transport_error';
      if(!retryable||delivery.attemptCount>=MAX_ATTEMPTS)return await this.repository.markDead(delivery.deliveryId,delivery.leaseToken,code)?'dead':'stale';
      const available=new Date(this.now().getTime()+Math.min(3_600_000,BASE_RETRY_MS*(2**Math.max(0,delivery.attemptCount-1))));
      return await this.repository.markRetry(delivery.deliveryId,delivery.leaseToken,code,available)?'retried':'stale';}
  }
}
function notificationContent(delivery:AgentNotificationDelivery):{title:string;body:string}{const en=delivery.locale==='en';
  if(delivery.event==='action_required')return en?{title:'OrihimeAI needs your confirmation',body:'Open OrihimeAI to review the next action.'}:
    {title:'OrihimeAIから確認があります',body:'OrihimeAIを開いて次の操作を確認してください。'};
  if(delivery.runStatus==='failed')return en?{title:'OrihimeAI could not finish the request',body:'Open OrihimeAI to review the status.'}:
    {title:'OrihimeAIが依頼を完了できませんでした',body:'OrihimeAIで状況を確認してください。'};
  return en?{title:'OrihimeAI finished the request',body:'Open OrihimeAI to review the result.'}:
    {title:'OrihimeAIが依頼を完了しました',body:'OrihimeAIで結果を確認できます。'};}
