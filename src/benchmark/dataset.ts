import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';

export const BBoxSchema = z
  .tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()])
  .refine(([left, top, right, bottom]) => left >= 0 && top >= 0 && right > left && bottom > top, {
    message: 'bbox must satisfy 0 <= left < right and 0 <= top < bottom'
  });

export type BBox = z.infer<typeof BBoxSchema>;

export const TargetCategorySchema = z.enum([
  'large_button',
  'small_icon',
  'checkbox',
  'adjacent_target'
]);
export type TargetCategory = z.infer<typeof TargetCategorySchema>;

export const DatasetSplitSchema = z.enum(['tuning', 'validation']);
export type DatasetSplit = z.infer<typeof DatasetSplitSchema>;

export const BenchmarkTargetSchema = z.object({
  id: z.string().min(1),
  split: DatasetSplitSchema,
  image: z.string().min(1),
  instruction: z.string().min(1),
  category: TargetCategorySchema,
  bbox: BBoxSchema
});

export type BenchmarkTarget = z.infer<typeof BenchmarkTargetSchema>;

export const DatasetFileSchema = z.object({
  version: z.number().int().positive().default(1),
  description: z.string().optional(),
  targets: z.array(BenchmarkTargetSchema).min(1)
});

export interface LoadedTarget extends BenchmarkTarget {
  imagePath: string;
  width: number;
  height: number;
  imageBuffer: Buffer;
}

export async function loadDataset(
  targetsJsonPath = path.resolve(process.cwd(), 'samples', 'targets.json'),
  splitFilter: DatasetSplit | 'all' = 'all'
): Promise<LoadedTarget[]> {
  const raw = await fs.readFile(targetsJsonPath, 'utf8');
  const parsed = DatasetFileSchema.parse(JSON.parse(raw));

  const seenIds = new Set<string>();
  for (const t of parsed.targets) {
    if (seenIds.has(t.id)) {
      throw new Error(`Duplicate target id in dataset: ${t.id}`);
    }
    seenIds.add(t.id);
  }

  const samplesDir = path.dirname(targetsJsonPath);
  const imagesDir = path.join(samplesDir, 'images');
  const imageCache = new Map<string, { width: number; height: number; buffer: Buffer }>();

  const filtered =
    splitFilter === 'all' ? parsed.targets : parsed.targets.filter((t) => t.split === splitFilter);

  const loaded: LoadedTarget[] = [];
  for (const target of filtered) {
    const imagePath = path.join(imagesDir, target.image);
    let cached = imageCache.get(imagePath);
    if (!cached) {
      const buffer = await fs.readFile(imagePath);
      const meta = await sharp(buffer).metadata();
      if (!meta.width || !meta.height) {
        throw new Error(`Could not determine dimensions for sample image: ${imagePath}`);
      }
      cached = { width: meta.width, height: meta.height, buffer };
      imageCache.set(imagePath, cached);
    }

    const [left, top, right, bottom] = target.bbox;
    if (right > cached.width || bottom > cached.height) {
      throw new Error(
        `Target "${target.id}" bbox [${target.bbox.join(', ')}] exceeds image dimensions ${cached.width}x${cached.height}`
      );
    }

    loaded.push({
      ...target,
      imagePath,
      width: cached.width,
      height: cached.height,
      imageBuffer: cached.buffer
    });
  }

  return loaded;
}
