import {
  BadRequestException,
  Controller,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PlantService } from './plant.service';
import type { Express } from 'express';

@Controller('plant')
export class PlantController {
  constructor(private readonly plantService: PlantService) {}

  @Post('analyze')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: 10 * 1024 * 1024 }, // 10 МБ
      fileFilter: (_req, file, cb) => {
        cb(null, /^image\//.test(file.mimetype));
      },
    }),
  )
  async analyzePlant(
    @UploadedFile() file: Express.Multer.File,
    @Query('llm') llm?: string,
  ) {
    if (!file) throw new BadRequestException('Изображение не загружено');
    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Файл должен быть изображением');
    }

    const withLlm = llm !== 'false';
    const result = await this.plantService.predict(file.buffer, { withLlm });

    return { success: true, data: result };
  }

  @Post('analyze/raw')
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  async analyzePlantRaw(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Изображение не загружено');
    const result = await this.plantService.predict(file.buffer, {
      withLlm: false,
    });
    return { success: true, data: result };
  }
}
