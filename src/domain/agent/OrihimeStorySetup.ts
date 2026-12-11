import { z } from 'zod';

const storySetupQuoteSchema = z.string().trim().min(1).max(500);
const storySetupAppearanceSchema = z.object({
  field: z.string().trim().min(1).max(100).describe('Visible physical appearance only. Human field IDs include hair.color, hair.length, eyes.color, skin_tone, height, build, clothing.category and distinguishing_features; nonhuman IDs include base_form, size and distinctive_features. Do not use personality, art style, role or threat level.'),
  value: z.string().trim().min(1).max(300).describe('A concrete visual trait grounded in quote. Use a catalog label when it matches; otherwise retain the literal custom value in its specific field (for example an unlisted hair color remains hair.color), never a generic fallback. A character role or personality is not physical appearance.'),
  quote: storySetupQuoteSchema,
}).strict();

/**
 * Evidence the Orihime planner claims to have re-read from the saved episode.
 * It is intentionally narrower than provider extraction; the service verifies
 * it against the actual manuscript before provider work starts.
 */
export const orihimeStorySetupSchema = z.object({
  characters: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    name_quote: storySetupQuoteSchema,
    entity_type: z.enum(['character', 'nonhuman']),
    appearance: z.array(storySetupAppearanceSchema).min(1).max(64),
  }).strict()).min(1).max(30),
}).strict();

export type OrihimeStorySetup = z.infer<typeof orihimeStorySetupSchema>;
