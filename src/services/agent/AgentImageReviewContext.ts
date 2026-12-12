import { AppError } from '../../domain/errors/index.js';
import { PAGE_GENERATION_INPUT_IMAGE_LIMITS } from '../../domain/constants/generation.js';
import type { GenerationQuotePlan } from '../../domain/types/generationQuote.js';
import type { AgentGenerationInput } from '../../domain/agent/AgentGenerationInput.js';
import type { GenerationJob } from '../../domain/types/job.js';
import type { PageGenerationLayoutControl } from '../../domain/types/pageGenerationLayout.js';
import type { PanelDialoguePosition, PanelDialogueType } from '../../domain/types/panel.js';
import type { AgentArtifactRecord } from '../../repositories/AgentArtifactRepository.js';

const AGENT_IMAGE_REVIEW_CONTEXT_MAX_BYTES = 64_000;

export class AgentImageReviewContextUnavailableError extends AppError {
  public constructor() {
    super(
      'IMAGE_REVIEW_CONTEXT_UNAVAILABLE',
      'The approved image review snapshot is unavailable. The candidate was kept and no new generation was started.',
      409,
    );
  }
}

export type AgentImageReviewContext =
  | {
      version: 'v1';
      source: 'accepted_generation_quote';
      target: { type: 'page'; id: string; inputRevision: string };
      page: {
        compilerBrief: string;
        requestKind: 'initial' | 'regenerate';
        generationMode: 'standard' | 'thinking';
        renderStyle: 'color' | 'monochrome';
        panelCount: number;
        panels: Array<{
          panelId: string;
          order: number;
          entityIds: string[];
          entityNames: string[];
          dialogue: Array<{
            entityId: string | null;
            speakerName: string | null;
            type: PanelDialogueType;
            position: PanelDialoguePosition;
            text: string;
          }>;
        }>;
        layoutControl: PageGenerationLayoutControl | null;
        references: Array<{
          entityId: string;
          stateId: string | null;
          refId: string;
          subjectLabel: string;
          modelInputOrder: number;
        }>;
        inputImages: Array<{
          role: 'entity_reference' | 'layout_reference';
          label: string;
          source: 'official_entity' | 'approved_agent_artifact' | 'generated_layout';
          subjectEntityId: string | null;
          referenceId: string | null;
        }>;
        previousPageImageSupplied: false;
      };
    }
  | {
      version: 'v1';
      source: 'accepted_generation_quote';
      target: { type: 'entity'; id: string; inputRevision: string };
      entity: {
        entityType: 'character' | 'nonhuman' | 'object';
        name: string;
        freeDescription: string | null;
        structuredFields: Record<string, unknown>;
        promptSupplement: string | null;
        state: { id: string; name: string; description: string } | null;
        inputImages: Array<{
          role: 'entity_reference';
          label: string;
          source: 'approved_agent_artifact';
          subjectEntityId: string | null;
          referenceId: string;
        }>;
      };
    };

export interface AgentImageReviewAuthorizedImage {
  id: string;
  s3Key: string;
  label: string;
}

export interface AgentImageReviewSnapshotPort {
  findAcceptedPlan(job: GenerationJob): Promise<GenerationQuotePlan | null>;
  signedUrl(s3Key: string): Promise<string>;
}

export function buildAgentImageReviewContext(input: {
  plan: GenerationQuotePlan;
  artifact: Pick<AgentArtifactRecord,
    'targetType' | 'targetId' | 'workId' | 'generationInputRevision' | 'sourceArtifactIds'>;
  approvedInstruction: string;
}): { context: AgentImageReviewContext; images: AgentImageReviewAuthorizedImage[] } {
  const { plan, artifact } = input;
  const targetId = artifact.targetId;
  const snapshot = plan.snapshot;
  const agentInput = snapshot.agentInput;
  if (targetId === null || artifact.targetType === null || agentInput === undefined
    || plan.workId !== artifact.workId
    || plan.targetId !== targetId
    || plan.inputRevision !== artifact.generationInputRevision
    || agentInput.instructions !== input.approvedInstruction
    || !sameIds(agentInput.references.map((reference) => reference.artifact_id), artifact.sourceArtifactIds)) {
    throw new AgentImageReviewContextUnavailableError();
  }

  if (artifact.targetType === 'page') {
    if (snapshot.kind !== 'page'
      || !['page_generate', 'page_regenerate'].includes(plan.operation)
      || snapshot.prompt.inputSnapshot.pageId !== targetId) {
      throw new AgentImageReviewContextUnavailableError();
    }
    const explicitSubjects = new Set(agentInput.references.flatMap((reference) => (
      reference.subject_entity_id === null ? [] : [reference.subject_entity_id]
    )));
    const explicitKeys = new Set(agentInput.references.map((reference) => reference.s3_key));
    const official = (snapshot.prompt.inputSnapshot.references ?? []).filter((reference) => (
      !explicitSubjects.has(reference.entityId) && !explicitKeys.has(reference.s3Key)
    ));
    const officialLabelBySubject = new Map((snapshot.prompt.inputSnapshot.references ?? []).map((reference) => (
      [reference.entityId, reference.subjectLabel] as const
    )));
    const agentInputImages = agentInput.references.map((reference) => ({
      role: 'entity_reference' as const,
      label: reference.subject_entity_id === null
        ? agentReferenceFallbackLabel(reference.purpose)
        : officialLabelBySubject.get(reference.subject_entity_id) ?? agentReferenceFallbackLabel(reference.purpose),
      source: 'approved_agent_artifact' as const,
      subjectEntityId: reference.subject_entity_id,
      referenceId: reference.artifact_id,
    }));
    const inputImages: Extract<AgentImageReviewContext, { target: { type: 'page' } }>['page']['inputImages'] = [
      ...official.map((reference) => ({
        role: 'entity_reference' as const,
        label: reference.subjectLabel,
        source: 'official_entity' as const,
        subjectEntityId: reference.entityId,
        referenceId: reference.refId,
      })),
      ...agentInputImages,
      ...(snapshot.prompt.layoutControl === null || snapshot.prompt.layoutControl === undefined ? [] : [{
        role: 'layout_reference' as const,
        label: 'page-layout-reference',
        source: 'generated_layout' as const,
        subjectEntityId: null,
        referenceId: null,
      }]),
    ];
    const context: AgentImageReviewContext = {
      version: 'v1', source: 'accepted_generation_quote',
      target: { type: 'page', id: targetId, inputRevision: plan.inputRevision },
      page: {
        compilerBrief: snapshot.prompt.compilerBrief,
        requestKind: snapshot.prompt.inputSnapshot.requestKind,
        generationMode: snapshot.prompt.inputSnapshot.generationMode,
        renderStyle: snapshot.prompt.inputSnapshot.renderStyle ?? 'color',
        panelCount: snapshot.prompt.inputSnapshot.panelCount,
        panels: snapshot.prompt.inputSnapshot.panels.map((panel) => ({
          panelId: panel.panelId, order: panel.order,
          entityIds: [...panel.entityIds], entityNames: [...panel.entityNames],
          dialogue: panel.dialogue.map((dialogue) => ({ ...dialogue })),
        })),
        layoutControl: snapshot.prompt.layoutControl ?? null,
        references: [
          ...official.map((reference, index) => ({
          entityId: reference.entityId, stateId: reference.stateId, refId: reference.refId,
          subjectLabel: reference.subjectLabel, modelInputOrder: index + 1,
          })),
          ...agentInput.references.flatMap((reference, index) => reference.subject_entity_id === null ? [] : [{
            entityId: reference.subject_entity_id, stateId: null, refId: reference.artifact_id,
            subjectLabel: agentInputImages[index]!.label, modelInputOrder: official.length + index + 1,
          }]),
        ],
        inputImages,
        previousPageImageSupplied: false,
      },
    };
    return bounded({ context, images: uniqueImages([
      ...official.map((reference) => ({ id: reference.refId, s3Key: reference.s3Key, label: reference.subjectLabel })),
      ...agentInput.references.map((reference, index) => ({
        id: reference.artifact_id, s3Key: reference.s3_key, label: agentInputImages[index]!.label,
      })),
    ]) });
  }

  if (artifact.targetType !== 'entity' || snapshot.kind !== 'entity'
    || plan.operation !== 'entity_preview' || snapshot.entity.entityId !== targetId) {
    throw new AgentImageReviewContextUnavailableError();
  }
  const context: AgentImageReviewContext = {
    version: 'v1', source: 'accepted_generation_quote',
    target: { type: 'entity', id: targetId, inputRevision: plan.inputRevision },
    entity: {
      entityType: snapshot.entity.entityType,
      name: snapshot.entity.name,
      freeDescription: snapshot.entity.freeDescription,
      structuredFields: snapshot.entity.structuredFields,
      promptSupplement: snapshot.entity.promptSupplement,
      state: snapshot.state === null ? null : {
        id: snapshot.state.stateId, name: snapshot.state.stateName, description: snapshot.state.stateDescription,
      },
      inputImages: agentInput.references.map((reference) => ({
        role: 'entity_reference', label: agentReferenceFallbackLabel(reference.purpose), source: 'approved_agent_artifact',
        subjectEntityId: reference.subject_entity_id, referenceId: reference.artifact_id,
      })),
    },
  };
  return bounded({ context, images: uniqueImages(agentInput.references.map((reference) => ({
    id: reference.artifact_id, s3Key: reference.s3_key, label: agentReferenceFallbackLabel(reference.purpose),
  }))) });
}

function agentReferenceFallbackLabel(purpose:AgentGenerationInput['references'][number]['purpose']):string{
  return `Agent ${purpose} reference`.slice(0, 160);
}

function bounded<T extends { context: AgentImageReviewContext; images: AgentImageReviewAuthorizedImage[] }>(value: T): T {
  const context = value.context;
  const declaredInputCount = context.target.type === 'page' && 'page' in context
    ? context.page.inputImages.length
    : 'entity' in context ? context.entity.inputImages.length : 0;
  if (value.images.length > PAGE_GENERATION_INPUT_IMAGE_LIMITS.MAX_ENTITY_REFERENCE_IMAGES
    || declaredInputCount > PAGE_GENERATION_INPUT_IMAGE_LIMITS.MAX_ENTITY_REFERENCE_IMAGES
    || Buffer.byteLength(JSON.stringify(value.context), 'utf8') > AGENT_IMAGE_REVIEW_CONTEXT_MAX_BYTES) {
    throw new AgentImageReviewContextUnavailableError();
  }
  return value;
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function uniqueImages(images: AgentImageReviewAuthorizedImage[]): AgentImageReviewAuthorizedImage[] {
  const keys = new Set<string>();
  return images.filter((image) => {
    if (keys.has(image.s3Key)) return false;
    keys.add(image.s3Key);
    return true;
  });
}
