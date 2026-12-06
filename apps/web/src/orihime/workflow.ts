import type { GenerationBatch } from '../../../../packages/api-contract/src/generationBatch.ts';
import { LyraApiClient } from '../lib/api.js';
import type { EpisodeRecord, GenerationJobRecord, PageRecord } from '../types/api.js';

export interface OrihimeSession { workId: string; chapterId: string; episodeId: string; title: string; }
type WorkflowStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface OrihimeWorkflowOptions { signal?: AbortSignal; onProgress?: (message: string) => void; storage?: WorkflowStorage; }
const SESSION_KEY = 'orihime.active-session'; const COUNTER_KEY = 'orihime.title-counter'; const CREATE_KEY = 'orihime.create-request-id';
const BATCH_KEY = 'orihime.batch.'; const PAGE_STAGE_KEY = 'orihime.pages.'; const MAX_POLLS = 900; const POLL_MS = 1_000;
class TerminalJobError extends Error {}

/** Orchestrates public API contracts only; it neither calls providers nor stores credentials. */
export class OrihimeWorkflow {
  private readonly storage: WorkflowStorage | undefined;
  private readonly api: LyraApiClient;
  private readonly options: OrihimeWorkflowOptions;
  private visit = 0;
  public constructor(api: LyraApiClient, options: OrihimeWorkflowOptions = {}) { this.api = api; this.options = options; this.storage = options.storage ?? (typeof sessionStorage === 'undefined' ? undefined : sessionStorage); }

  public async create(): Promise<OrihimeSession> {
    this.checkAbort(); const visit = this.visit; const cached = this.readSession(); if (cached !== null) return cached;
    const index = Number(this.storage?.getItem(COUNTER_KEY) ?? '0') + 1; const title = `織姫 ${String(index).padStart(3, '0')}`;
    const requestId = this.storage?.getItem(CREATE_KEY) ?? crypto.randomUUID(); this.storage?.setItem(CREATE_KEY, requestId); this.progress('話を作成しています');
    const created = await this.apiCall(() => this.api.bootstrapWork({ title, mode: 'one_shot', request_id: requestId })); this.ensureCurrentVisit(visit);
    const session = { workId: created.work.id, chapterId: created.chapter.id, episodeId: created.episode.id, title };
    this.storage?.setItem(SESSION_KEY, JSON.stringify(session)); this.storage?.setItem(COUNTER_KEY, String(index)); this.storage?.removeItem(CREATE_KEY); return session;
  }
  /** Clear the active session and invalidate in-flight operations from this visit. */
  public end(): void { this.visit += 1; this.storage?.removeItem(SESSION_KEY); this.storage?.removeItem(CREATE_KEY); }

  public async saveStory(session: OrihimeSession, story: string): Promise<void> {
    if (story.trim().length === 0) throw new Error('本文を入力してください。'); const episode = await this.latestEpisode(session); this.progress('本文を保存しています');
    await this.apiCall(() => this.api.updateEpisode(session.episodeId, { expected_updated_at: episode.updated_at, title: session.title, story_input_mode: 'full', story_full_draft: story, estimated_pages: 4 }));
  }
  public async characters(session: OrihimeSession): Promise<void> {
    const existing = await this.apiCall(() => this.api.listGenerationBatches(session.workId, null)); const active = existing.find((batch) => batch.kind === 'character_references' && resumable(batch));
    if (active !== undefined) return this.finishBatch(active, 'キャラクター画像を生成しています');
    // A completed image batch does not prove the latest script's cast is complete.
    // Refresh extraction on an explicit retry; missing_only preserves confirmed images.
    const episode = await this.latestEpisode(session); this.progress('キャラクターと外見の変化を抽出しています'); await this.apiCall(() => this.api.autofillEpisodeCharacters(session.episodeId, { version: episode.version }));
    const batch = await this.apiCall(() => this.api.createGenerationBatchQuote({ work_id: session.workId, kind: 'character_references', selection: 'missing_only', render_style: 'color' })); await this.acceptAndFinish(batch, 'キャラクター画像を生成しています');
  }
  public async pages(session: OrihimeSession): Promise<void> {
    const stageKey = `${PAGE_STAGE_KEY}${session.episodeId}.stage`;
    let stage = this.storage?.getItem(stageKey) ?? 'none';
    let pages = (await this.apiCall(() => this.api.getPages(session.episodeId))).pages;
    if (stage.startsWith('skeleton-job:')) {
      try { await this.waitJob(stage.slice('skeleton-job:'.length), 'ページ構成を作成しています'); stage = 'skeleton'; this.storage?.setItem(stageKey, stage); }
      catch (error) { if(error instanceof TerminalJobError)this.storage?.setItem(stageKey, 'none'); throw error; }
      pages = (await this.apiCall(() => this.api.getPages(session.episodeId))).pages;
    }
    if (stage.startsWith('autofill-job:')) {
      try { await this.waitJob(stage.slice('autofill-job:'.length), '脚本をページに反映しています'); stage = 'autofilled'; this.storage?.setItem(stageKey, stage); }
      catch (error) { if(error instanceof TerminalJobError)this.storage?.setItem(stageKey, 'skeleton'); throw error; }
      pages = (await this.apiCall(() => this.api.getPages(session.episodeId))).pages;
    }
    if (pages.length === 0 && stage === 'none') {
      this.progress('4ページの構成を作成しています');
      const skeleton = await this.apiCall(() => this.api.generatePageSkeleton(session.episodeId, { language: 'ja' }));
      if ('job_id' in skeleton) {
        stage = `skeleton-job:${skeleton.job_id}`; this.storage?.setItem(stageKey, stage);
        try { await this.waitJob(skeleton.job_id, 'ページ構成を作成しています'); } catch (error) { if(error instanceof TerminalJobError)this.storage?.setItem(stageKey, 'none'); throw error; }
      }
      stage = 'skeleton'; this.storage?.setItem(stageKey, stage); pages = (await this.apiCall(() => this.api.getPages(session.episodeId))).pages;
    }
    if (stage === 'none' && pages.length > 0) { stage = 'skeleton'; this.storage?.setItem(stageKey, stage); }
    if (stage === 'skeleton') {
      this.progress('脚本をページに反映しています');
      const autofill = await this.apiCall(() => this.api.autofillEpisodePagesFromStory(session.episodeId, 'ja'));
      this.storage?.setItem(stageKey, `autofill-job:${autofill.job_id}`);
      try { await this.waitJob(autofill.job_id, '脚本をページに反映しています'); }
      catch(error) {if(error instanceof TerminalJobError)this.storage?.setItem(stageKey,'skeleton');throw error;}
      stage = 'autofilled'; this.storage?.setItem(stageKey, stage);
      pages = (await this.apiCall(() => this.api.getPages(session.episodeId))).pages;
    }
    this.assertFourPages(pages); const batches = await this.apiCall(() => this.api.listGenerationBatches(session.workId, session.episodeId)); const active = batches.find((batch) => batch.kind === 'pages' && resumable(batch));
    if (active !== undefined) await this.finishBatch(active, 'ページ画像を生成しています'); else if (!pages.every((page) => page.generated_image !== null)) { const batch = await this.apiCall(() => this.api.createGenerationBatchQuote({ work_id: session.workId, episode_id: session.episodeId, kind: 'pages', selection: 'missing_only', render_style: 'color' })); await this.acceptAndFinish(batch, 'ページ画像を生成しています'); }
    this.assertFourPages((await this.apiCall(() => this.api.getPages(session.episodeId))).pages);
  }
  public async regenerateCharacter(entityId: string, patch: Record<string, unknown>): Promise<void> {
    this.progress('キャラクターを更新しています'); await this.apiCall(() => this.api.updateEntity(entityId, patch)); const job = await this.apiCall(() => this.api.generatePreferredEntityReference(entityId, undefined)); const completed = await this.waitJob(job.job_id, 'キャラクター画像を生成しています'); const candidateToken = requiredCandidateToken(completed);
    await this.apiCall(() => this.api.confirmEntityReference(entityId, { selected_candidate_tokens: [candidateToken], primary_candidate_token: candidateToken })); const states = await this.apiCall(() => this.api.getEntityStates(entityId));
    for (const state of states.entity_states) { this.checkAbort(); this.progress('外見の変化の画像を更新しています'); const stateJob = await this.apiCall(() => this.api.generateEntityStateReference(entityId, state.id)); const stateCompleted = await this.waitJob(stateJob.job_id, '外見の変化の画像を生成しています'); await this.apiCall(() => this.api.confirmEntityStateReference(entityId, state.id, { candidate_token: requiredCandidateToken(stateCompleted), expected_state_revision: stateJob.state_revision })); }
  }
  public async regeneratePage(pageId: string): Promise<void> { const page = await this.apiCall(() => this.api.getPage(pageId)); if (page.status === 'confirmed') await this.apiCall(() => this.api.reopenPage(pageId)); const job = await this.apiCall(() => this.api.generatePreferredPage(pageId, true, undefined)); await this.waitJob(job.job_id, 'ページ画像を再生成しています'); }
  public async regenerateState(entityId: string, stateId: string): Promise<void> {
    const stateJob = await this.apiCall(() => this.api.generateEntityStateReference(entityId, stateId));
    const completed = await this.waitJob(stateJob.job_id, '外見の変化の画像を作成しています');
    await this.apiCall(() => this.api.confirmEntityStateReference(entityId, stateId, { candidate_token: requiredCandidateToken(completed), expected_state_revision: stateJob.state_revision }));
  }
  private async acceptAndFinish(batch: GenerationBatch, message: string): Promise<void> {
    if (batch.items.length === 0 && batch.blockers.length > 0) throw new Error(batchError(batch, '生成を開始できませんでした。'));
    await this.finishBatch(batch, message);
  }
  private async finishBatch(batch: GenerationBatch, message: string): Promise<void> {
    const key = `${BATCH_KEY}${batch.batch_id}.request-key`;
    let requestKey = this.storage?.getItem(key);
    let current = batch;
    // A persisted paused batch represents an explicit retry by this new visit.
    // A pause observed after acceptance/resume must be surfaced, not retried in a loop.
    let mayResumePausedBatch = current.status === 'paused';
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      this.checkAbort(); this.progress(message);
      if (current.status === 'completed') { this.storage?.removeItem(key); return; }
      if (current.status === 'cancelled' || current.status === 'needs_review') throw new Error(batchError(current, '一括生成を完了できませんでした。'));
      if (current.status === 'quoted') {
        if (Date.parse(current.expires_at) <= Date.now()) throw new Error('生成の受付期限が切れました。同じボタンでもう一度お試しください。');
        requestKey ??= crypto.randomUUID(); this.storage?.setItem(key, requestKey);
        current = await this.apiCall(() => this.api.acceptGenerationBatch(current.batch_id, { request_key: requestKey!, auto_confirm: true }));
        continue;
      }
      if (current.status === 'paused') {
        if (!requestKey) throw new Error(batchError(current, '一括生成を再開する情報がありません。スタッフにお声がけください。'));
        if (!mayResumePausedBatch) throw new Error(batchPauseError(current));
        mayResumePausedBatch = false;
        current = await this.apiCall(() => this.api.resumeGenerationBatch(current.batch_id, { request_key: requestKey! }));
        continue;
      }
      await delay(POLL_MS, this.options.signal);
      current = await this.apiCall(() => this.api.getGenerationBatch(current.batch_id));
    }
    throw new Error('一括生成の待機上限（15分）に達しました。');
  }
  private async waitJob(jobId: string, message: string): Promise<GenerationJobRecord> { for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) { this.checkAbort(); this.progress(message); const job = await this.apiCall(() => this.api.getJob(jobId)); if (job.status === 'completed') return job; if (job.status === 'failed' || job.status === 'cancelled') throw new TerminalJobError(job.error_message ?? `生成ジョブが${job.status}になりました。`); await delay(POLL_MS, this.options.signal); } throw new Error('生成ジョブの待機上限（15分）に達しました。'); }
  private async latestEpisode(session: OrihimeSession): Promise<EpisodeRecord> { const episode = (await this.apiCall(() => this.api.getEpisodes(session.chapterId))).episodes.find((item) => item.id === session.episodeId); if (episode === undefined) throw new Error('現在の話を取得できません。'); return episode; }
  private async apiCall<T>(operation: () => Promise<T>): Promise<T> { const visit = this.visit; this.checkAbort(); const result = await operation(); this.checkAbort(); this.ensureCurrentVisit(visit); return result; }
  private ensureCurrentVisit(visit: number): void { if (this.visit !== visit) throw new DOMException('The operation was aborted.', 'AbortError'); }
  private assertFourPages(pages: readonly PageRecord[]): void { if (pages.length !== 4) throw new Error(`織姫は4ページ固定です。現在のページ数: ${pages.length}`); }
  private progress(message: string): void { this.options.onProgress?.(message); }
  private checkAbort(): void { if (this.options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError'); }
  private readSession(): OrihimeSession | null { const value = this.storage?.getItem(SESSION_KEY); if (value === null || value === undefined) return null; try { const parsed = JSON.parse(value) as OrihimeSession; return validSession(parsed) ? parsed : null; } catch { return null; } }
}
function terminal(status: GenerationBatch['status']): boolean { return status === 'completed' || status === 'cancelled' || status === 'needs_review'; }
function resumable(batch: GenerationBatch): boolean { return !terminal(batch.status) && (batch.status !== 'quoted' || Date.parse(batch.expires_at) > Date.now()); }
function batchError(batch: GenerationBatch, fallback: string): string {
  const blocker = batch.blockers[0];
  if (blocker?.code === 'INPUT_CHANGED') return '入力内容が更新されたため、一括生成を停止しました。保存済みの内容を確認してから、もう一度生成してください。';
  return batch.blockers.map((item) => item.message).join(' / ') || fallback;
}
function batchPauseError(batch: GenerationBatch): string {
  const blocker = batch.blockers[0];
  if (blocker?.code === 'INSUFFICIENT_CREDITS') return '展示用アカウントのクレジットが不足しています。スタッフにお声がけください。補充後、同じボタンから再試行できます。';
  if (blocker?.code === 'CAPACITY_WAIT') return '画像生成が混み合っています。しばらくしてから、もう一度画像を生成してください。';
  return batchError(batch, '一括生成は停止しています。内容を確認してから、もう一度画像を生成してください。');
}
function validSession(value: OrihimeSession): boolean { return typeof value.workId === 'string' && typeof value.chapterId === 'string' && typeof value.episodeId === 'string' && typeof value.title === 'string'; }
function requiredCandidateToken(job: GenerationJobRecord): string { const candidate = findCandidateToken(job.result) ?? findCandidateToken(job.params); if (candidate === null) throw new Error('生成済み候補の確認トークンを取得できませんでした。'); return candidate; }
function findCandidateToken(value: unknown): string | null { if (typeof value !== 'object' || value === null) return null; const record = value as Record<string, unknown>; if (typeof record.candidate_token === 'string') return record.candidate_token; if (!Array.isArray(record.candidates)) return null; const first = record.candidates.find((candidate): candidate is Record<string, unknown> => typeof candidate === 'object' && candidate !== null); return first !== undefined && typeof first.candidate_token === 'string' ? first.candidate_token : null; }
function delay(ms: number, signal?: AbortSignal): Promise<void> { return new Promise((resolve, reject) => { const onAbort = (): void => { clearTimeout(id); reject(new DOMException('The operation was aborted.', 'AbortError')); }; const id = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms); signal?.addEventListener('abort', onAbort, { once: true }); }); }
