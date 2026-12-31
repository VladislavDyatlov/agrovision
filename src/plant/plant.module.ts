import { Module } from '@nestjs/common';
import { PlantController } from './plant.controller';
import { PlantService } from './plant.service';
import { LlmService } from './llm.service';

@Module({
  controllers: [PlantController],
  providers: [PlantService, LlmService],
  exports: [PlantService],
})
export class PlantModule {}
