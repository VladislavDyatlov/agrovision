import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as tf from '@tensorflow/tfjs-node';
import * as fs from 'fs/promises';
import * as path from 'path';
import sharp = require('sharp');
import { LlmService } from './llm.service';

export interface PredictionResult {
  isUnknown: boolean;
  isAmbiguous?: boolean;
  message?: string;
  className: string;
  probability: number;
  recommendation: any | null;
  alternatives?: Array<{
    className: string;
    probability: number;
    recommendation: any | null;
  }>;
  allProbabilities?: Array<{ className: string; probability: number }>;
  llmAdvice?: string | null;
}

@Injectable()
export class PlantService implements OnModuleInit {
  private readonly logger = new Logger(PlantService.name);
  private model!: tf.LayersModel | tf.GraphModel;
  private labels: string[] = [];
  private readonly recommendations = new Map<string, any>();

  private readonly modelDir = path.join(
    process.cwd(),
    process.env.MODEL_DIR ?? 'models/final_plant_model',
  );
  private readonly inputSize = Number(process.env.MODEL_INPUT_SIZE ?? 224);
  private readonly preprocess = (process.env.MODEL_PREPROCESS ?? '0-1') as
    '0-1' | '-1-1' | 'none';
  private readonly CONFIDENCE_THRESHOLD = Number(
    process.env.CONFIDENCE_THRESHOLD ?? 0.7,
  );

  constructor(private readonly llm: LlmService) {}

  async onModuleInit() {
    await Promise.all([this.loadRecommendations(), this.loadModel()]);
  }

  // ---------- данные ----------

  private async loadRecommendations() {
    try {
      const file = path.join(
        process.cwd(),
        'src/plant/data',
        'plant-recommendations.json',
      );
      const raw = await fs.readFile(file, 'utf-8');
      Object.entries(JSON.parse(raw)).forEach(([k, v]) =>
        this.recommendations.set(k, v),
      );
      this.logger.log(`Загружено рекомендаций: ${this.recommendations.size}`);
    } catch (err) {
      this.logger.error('Не удалось загрузить рекомендации', err as Error);
    }
  }

  private async loadModel() {
    this.logger.log(`Загрузка модели из ${this.modelDir}...`);

    // метки
    const classNamesPath = path.join(this.modelDir, 'class_names.json');
    try {
      const raw = await fs.readFile(classNamesPath, 'utf-8');
      const parsed = JSON.parse(raw);
      this.labels = Array.isArray(parsed) ? parsed : (parsed.labels ?? []);
    } catch {
      this.logger.warn('class_names.json не найден, пробуем metadata.json');
      const meta = JSON.parse(
        await fs.readFile(path.join(this.modelDir, 'metadata.json'), 'utf-8'),
      );
      this.labels = meta.labels ?? [];
    }

    const modelJsonPath = path.join(this.modelDir, 'model.json');

    try {
      this.model = await tf.loadGraphModel(`file://${modelJsonPath}`);
      this.logger.log('Модель загружена как GraphModel');
    } catch (e) {
      console.log(e);
      this.logger.warn('GraphModel не удалась, пробуем LayersModel');
      this.model = await tf.loadLayersModel(`file://${modelJsonPath}`);
      this.logger.log('Модель загружена как LayersModel');
    }

    this.logger.log(
      `Модель готова. Классов: ${this.labels.length}. Препроцесс: ${this.preprocess}`,
    );

    // warm-up
    try {
      const warm = tf.zeros([1, this.inputSize, this.inputSize, 3]);
      const out = this.model.predict(warm) as tf.Tensor;
      out.dispose();
      warm.dispose();
      this.logger.log('Warm-up OK');
    } catch (err) {
      this.logger.warn('Warm-up не удался', err as Error);
    }
  }

  // ---------- инференс ----------

  private async toTensor(imageBuffer: Buffer): Promise<tf.Tensor4D> {
    const raw = await sharp(imageBuffer)
      .resize(this.inputSize, this.inputSize, { fit: 'cover' })
      .removeAlpha()
      .toColorspace('srgb')
      .raw()
      .toBuffer();

    let t = tf.tensor3d(
      new Uint8Array(raw),
      [this.inputSize, this.inputSize, 3],
      'float32',
    );

    if (this.preprocess === '0-1') t = t.div(255);
    else if (this.preprocess === '-1-1') t = t.div(127.5).sub(1);

    return t.expandDims(0) as tf.Tensor4D;
  }

  async predict(
    imageBuffer: Buffer,
    opts: { withLlm?: boolean } = {},
  ): Promise<PredictionResult> {
    if (!this.model) throw new Error('Модель не загружена');

    const input = await this.toTensor(imageBuffer);
    let output: tf.Tensor | undefined;
    try {
      output = this.model.predict(input) as tf.Tensor;
      const probs = Array.from(await output.data());
      return await this.buildResult(probs, opts);
    } finally {
      input.dispose();
      output?.dispose();
    }
  }

  private async buildResult(
    probs: number[],
    opts: { withLlm?: boolean },
  ): Promise<PredictionResult> {
    const ranked = probs
      .map((p, i) => ({
        className: this.labels[i] ?? `Класс ${i}`,
        probability: p,
      }))
      .sort((a, b) => b.probability - a.probability);

    const top = ranked[0];
    const gap = ranked.length > 1 ? top.probability - ranked[1].probability : 1;
    const isUnknown = top.probability < this.CONFIDENCE_THRESHOLD;
    const isAmbiguous = !isUnknown && gap < 0.1;

    if (isUnknown) {
      const result: PredictionResult = {
        isUnknown: true,
        message: 'Не удалось определить растение с достаточной уверенностью',
        className: 'Неизвестно',
        probability: top.probability,
        recommendation: null,
        allProbabilities: ranked.slice(0, 3),
      };
      if (opts.withLlm) result.llmAdvice = await this.generateAdvice(result);
      return result;
    }

    const recommendation = this.recommendations.get(top.className) ?? null;
    const alternatives = isAmbiguous
      ? ranked.slice(1, 3).map((r) => ({
          className: r.className,
          probability: r.probability,
          recommendation: this.recommendations.get(r.className) ?? null,
        }))
      : undefined;

    const result: PredictionResult = {
      isUnknown: false,
      ...(isAmbiguous && {
        isAmbiguous: true,
        message: 'Результат неоднозначен',
        alternatives,
      }),
      className: top.className,
      probability: top.probability,
      recommendation,
    };

    if (opts.withLlm) result.llmAdvice = await this.generateAdvice(result);
    return result;
  }

  // ---------- LLM ----------

  private async generateAdvice(pred: PredictionResult): Promise<string | null> {
    const alternatives = pred.alternatives
      ?.map((a) => `${a.className} (${(a.probability * 100).toFixed(1)}%)`)
      .join(', ');

    const context = [
      `Класс: ${pred.className}`,
      `Уверенность модели: ${(pred.probability * 100).toFixed(1)}%`,
      alternatives ? `Альтернативы: ${alternatives}` : '',
      pred.recommendation
        ? `Справочные данные:\n${JSON.stringify(pred.recommendation, null, 2)}`
        : 'Справочные данные отсутствуют.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const system =
      'Ты — опытный агроном-фитопатолог. Отвечай на русском, структурированно и практично. ' +
      'Не выдумывай факты, которых нет в справочной информации.';

    const prompt = `Пользователь прислал фото растения. Система компьютерного зрения дала заключение:

${context}

Составь ответ на русском в Markdown:

## Диагноз
## Признаки
## Что делать сейчас
## Профилактика
## Уточняющие вопросы (2–3)`;

    return this.llm.generate({
      prompt,
      system,
      temperature: 0.4,
      maxTokens: 800,
    });
  }
}
