import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import type { MobilePushPlatform } from '../domain/constants/mobilePush.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type { WorkChatAgentPushCapabilityPort } from '../services/notification/PushTokenRegistryService.js';

export type AgentNotificationEvent = 'terminal' | 'action_required';
export interface AgentNotificationDelivery {
  deliveryId:string;pushTokenId:string;leaseToken:string;attemptCount:number;platform:MobilePushPlatform;locale:'ja'|'en';
  tokenCiphertext:string;encryptionKeyId:string;organizationId:string|null;workId:string;chatId:string;runId:string;
  event:AgentNotificationEvent;runStatus:'waiting_user'|'completed'|'partially_completed'|'failed';
  waitReason:'clarification'|'approval'|'additional_credit'|'image_adoption'|'conflict'|null;
}
export interface AgentNotificationEnqueueResult {outboxId:string;created:boolean;deliveryCount:number}
interface RunRow extends QueryResultRow {run_id:string;chat_id:string;user_id:string;organization_id:string|null;work_id:string;
  status:AgentNotificationDelivery['runStatus'];wait_reason:AgentNotificationDelivery['waitReason'];state_version:number}
interface DeliveryRow extends QueryResultRow {delivery_id:string;push_token_id:string;lease_token:string;attempt_count:number;
  platform:MobilePushPlatform;locale:'ja'|'en';token_ciphertext:string;encryption_key_id:string;organization_id:string|null;
  work_id:string;chat_id:string;run_id:string;event_type:AgentNotificationEvent;run_status:AgentNotificationDelivery['runStatus'];
  wait_reason:AgentNotificationDelivery['waitReason']}

export class PostgresAgentNotificationRepository implements WorkChatAgentPushCapabilityPort {
  public constructor(private readonly database:DatabaseClient&TransactionRunner){}
  public async setWorkChatAgentV1(userId:string,installationId:string,enabled:boolean):Promise<void>{
    await this.database.transaction(async(client)=>{const token=await client.query<{id:string}>(
      'SELECT id FROM mobile_push_tokens WHERE user_id=$1::uuid AND installation_id=$2::uuid FOR UPDATE',[userId,installationId]);
      const id=token.rows[0]?.id;if(id===undefined)return;
      if(!enabled){await client.query('DELETE FROM agent_push_capabilities WHERE push_token_id=$1::uuid',[id]);return;}
      await client.query(`INSERT INTO agent_push_capabilities(push_token_id,work_chat_agent_v1) VALUES($1::uuid,true)
        ON CONFLICT(push_token_id) DO UPDATE SET work_chat_agent_v1=true,updated_at=NOW()`,[id]);
      await client.query(`INSERT INTO agent_notification_deliveries(outbox_id,push_token_id)
        SELECT outbox.id,$1::uuid FROM agent_notification_outbox outbox JOIN agent_runs runs ON runs.id=outbox.run_id
          AND runs.state_version=outbox.state_version
        JOIN agent_chats chats ON chats.id=outbox.chat_id AND chats.retired_at IS NULL
        WHERE outbox.user_id=$2::uuid AND outbox.created_at>=NOW()-INTERVAL '5 minutes'
        ON CONFLICT(outbox_id,push_token_id) DO NOTHING`,[id,userId]);});
  }
  public async enqueueForRun(runId:string):Promise<AgentNotificationEnqueueResult|null>{
    return this.database.transaction(async(client)=>{const found=await client.query<RunRow>(`SELECT runs.id AS run_id,runs.chat_id,
      runs.actor_user_id AS user_id,runs.organization_id,chats.work_id,runs.status,runs.wait_reason,runs.state_version
      FROM agent_runs runs JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL
      WHERE runs.id=$1::uuid FOR UPDATE OF runs`,[runId]);
      const run=found.rows[0];if(run===undefined)return null;const event=notificationEvent(run.status,run.wait_reason);if(event===null)return null;
      const inserted=await client.query<{id:string}>(`INSERT INTO agent_notification_outbox(run_id,chat_id,user_id,organization_id,
        work_id,event_type,run_status,wait_reason,state_version) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$9)
        ON CONFLICT(run_id,state_version,event_type) DO NOTHING RETURNING id`,[run.run_id,run.chat_id,run.user_id,run.organization_id,
        run.work_id,event,run.status,run.wait_reason,run.state_version]);const created=inserted.rows[0]?.id;
      if(created===undefined){const existing=await client.query<{id:string}>(`SELECT id FROM agent_notification_outbox WHERE
        run_id=$1::uuid AND state_version=$2 AND event_type=$3`,[runId,run.state_version,event]);return existing.rows[0]===undefined?null:
        {outboxId:existing.rows[0].id,created:false,deliveryCount:0};}
      const deliveries=await client.query(`INSERT INTO agent_notification_deliveries(outbox_id,push_token_id)
        SELECT $1::uuid,tokens.id FROM mobile_push_tokens tokens JOIN agent_push_capabilities capability
          ON capability.push_token_id=tokens.id AND capability.work_chat_agent_v1=true WHERE tokens.user_id=$2::uuid
        ON CONFLICT(outbox_id,push_token_id) DO NOTHING`,[created,run.user_id]);
      return {outboxId:created,created:true,deliveryCount:deliveries.rowCount??0};});
  }
  public captureRun(runId:string):Promise<AgentNotificationEnqueueResult|null>{return this.enqueueForRun(runId);}
  public async recoverMissing(limit:number):Promise<number>{const runIds=await this.listMissingRunIds(limit);let recovered=0;
    for(const runId of runIds){if((await this.enqueueForRun(runId))?.created===true)recovered+=1;}return recovered;}
  public async listMissingRunIds(limit:number):Promise<string[]>{const bounded=Number.isInteger(limit)?Math.max(1,Math.min(100,limit)):1;
    const result=await this.database.query<{id:string}>(`SELECT runs.id FROM agent_runs runs
      JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL WHERE
      (runs.status IN('completed','partially_completed','failed') OR (runs.status='waiting_user' AND runs.wait_reason IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM agent_notification_outbox outbox WHERE outbox.run_id=runs.id
        AND outbox.state_version=runs.state_version AND outbox.event_type=CASE WHEN runs.status='waiting_user' THEN 'action_required' ELSE 'terminal' END)
      ORDER BY runs.updated_at,runs.id LIMIT $1`,[bounded]);return result.rows.map((row)=>row.id);}
  public async claimPending(limit:number):Promise<AgentNotificationDelivery[]>{const bounded=Number.isInteger(limit)?Math.max(1,Math.min(100,limit)):1;
    return this.database.transaction(async(client)=>{await cancelInvalid(client);
      const lease=randomUUID();const result=await client.query<DeliveryRow>(claimSql,[bounded,lease]);return result.rows.map(mapDelivery);});}
  public async isCurrent(id:string,lease:string):Promise<boolean>{const result=await this.database.query(currentSql,[id,lease]);
    if((result.rowCount??0)===1)return true;await this.database.query(`UPDATE agent_notification_deliveries SET status='cancelled',
      lease_token=NULL,locked_at=NULL,updated_at=NOW() WHERE id=$1::uuid AND lease_token=$2::uuid AND status='processing'`,[id,lease]);return false;}
  public markSent(id:string,lease:string):Promise<boolean>{return this.mark(id,lease,'sent',null,null)}
  public markDead(id:string,lease:string,error:string):Promise<boolean>{return this.mark(id,lease,'dead',error,null)}
  public markRetry(id:string,lease:string,error:string,at:Date):Promise<boolean>{return this.mark(id,lease,'pending',error,at)}
  public async deletePushToken(id:string):Promise<void>{await this.database.query('DELETE FROM mobile_push_tokens WHERE id=$1::uuid',[id]);}
  private async mark(id:string,lease:string,status:'sent'|'dead'|'pending',error:string|null,at:Date|null):Promise<boolean>{
    const result=await this.database.query(`UPDATE agent_notification_deliveries SET status=$3,error_code=$4,available_at=COALESCE($5,available_at),
      sent_at=CASE WHEN $3='sent' THEN NOW() END,lease_token=NULL,locked_at=NULL,updated_at=NOW()
      WHERE id=$1::uuid AND lease_token=$2::uuid AND status='processing'`,[id,lease,status,error,at]);return(result.rowCount??0)===1;}
}

async function cancelInvalid(client:DatabaseClient):Promise<void>{await client.query(`UPDATE agent_notification_deliveries deliveries
  SET status='cancelled',lease_token=NULL,locked_at=NULL,error_code=NULL,updated_at=NOW()
  WHERE deliveries.status IN ('pending','processing') AND NOT EXISTS(SELECT 1 FROM agent_notification_outbox outbox
    JOIN agent_runs runs ON runs.id=outbox.run_id AND runs.state_version=outbox.state_version
    JOIN users actor ON actor.id=outbox.user_id AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
    JOIN mobile_push_tokens token ON token.id=deliveries.push_token_id AND token.user_id=outbox.user_id
    JOIN agent_push_capabilities capability ON capability.push_token_id=token.id AND capability.work_chat_agent_v1=true
    JOIN works work ON work.id=outbox.work_id AND work.deletion_started_at IS NULL
    JOIN agent_chats chat ON chat.id=outbox.chat_id AND chat.retired_at IS NULL WHERE outbox.id=deliveries.outbox_id
    AND(outbox.organization_id IS NULL OR EXISTS(SELECT 1 FROM organization_members member WHERE
      member.organization_id=outbox.organization_id AND member.user_id=outbox.user_id AND member.status='active')))`);}
const claimSql=`WITH candidates AS MATERIALIZED(SELECT deliveries.id FROM agent_chats candidate_chat
  JOIN agent_notification_outbox candidate_outbox ON candidate_outbox.chat_id=candidate_chat.id
  JOIN agent_notification_deliveries deliveries ON deliveries.outbox_id=candidate_outbox.id
  WHERE candidate_chat.retired_at IS NULL AND (
    (deliveries.status='pending' AND deliveries.available_at<=NOW())
    OR (deliveries.status='processing' AND deliveries.locked_at<NOW()-INTERVAL '5 minutes'))
  ORDER BY deliveries.available_at,deliveries.id FOR UPDATE OF candidate_chat SKIP LOCKED LIMIT $1),claimed AS(UPDATE agent_notification_deliveries deliveries
  SET status='processing',lease_token=$2::uuid,locked_at=NOW(),attempt_count=attempt_count+1,updated_at=NOW()
  WHERE deliveries.id IN(SELECT id FROM candidates)
    AND ((deliveries.status='pending' AND deliveries.available_at<=NOW())
      OR (deliveries.status='processing' AND deliveries.locked_at<NOW()-INTERVAL '5 minutes')) RETURNING deliveries.*)
  SELECT claimed.id AS delivery_id,claimed.push_token_id,claimed.lease_token,claimed.attempt_count,token.platform,token.locale,
  token.token_ciphertext,token.encryption_key_id,outbox.organization_id,outbox.work_id,outbox.chat_id,outbox.run_id,
  outbox.event_type,outbox.run_status,outbox.wait_reason FROM claimed JOIN agent_notification_outbox outbox ON outbox.id=claimed.outbox_id
  JOIN mobile_push_tokens token ON token.id=claimed.push_token_id ORDER BY claimed.id`;
const currentSql=`SELECT deliveries.id FROM agent_notification_deliveries deliveries JOIN agent_notification_outbox outbox ON outbox.id=deliveries.outbox_id
  JOIN agent_runs runs ON runs.id=outbox.run_id AND runs.state_version=outbox.state_version
  JOIN agent_chats chat ON chat.id=outbox.chat_id AND chat.retired_at IS NULL
  JOIN users actor ON actor.id=outbox.user_id AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
  JOIN mobile_push_tokens token ON token.id=deliveries.push_token_id AND token.user_id=outbox.user_id
  JOIN agent_push_capabilities capability ON capability.push_token_id=token.id AND capability.work_chat_agent_v1=true
  WHERE deliveries.id=$1::uuid AND deliveries.lease_token=$2::uuid AND deliveries.status='processing'
  AND(outbox.organization_id IS NULL OR EXISTS(SELECT 1 FROM organization_members member WHERE
    member.organization_id=outbox.organization_id AND member.user_id=outbox.user_id AND member.status='active'))`;
function notificationEvent(status:string,reason:string|null):AgentNotificationEvent|null{if(status==='completed'||status==='partially_completed'||status==='failed')return'terminal';return status==='waiting_user'&&reason!==null?'action_required':null;}
function mapDelivery(row:DeliveryRow):AgentNotificationDelivery{return{deliveryId:row.delivery_id,pushTokenId:row.push_token_id,
  leaseToken:row.lease_token,attemptCount:row.attempt_count,platform:row.platform,locale:row.locale,tokenCiphertext:row.token_ciphertext,
  encryptionKeyId:row.encryption_key_id,organizationId:row.organization_id,workId:row.work_id,chatId:row.chat_id,runId:row.run_id,
  event:row.event_type,runStatus:row.run_status,waitReason:row.wait_reason};}
