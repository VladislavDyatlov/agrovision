import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PlantModule } from './plant/plant.module';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PlantModule],
})
export class AppModule {}
