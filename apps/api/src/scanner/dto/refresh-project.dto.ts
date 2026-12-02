import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RefreshProjectDto {
  @ApiProperty({
    maxLength: 32768,
    description: 'Absolute scanned project directory path to refresh',
  })
  @IsString({ message: 'path must be a string' })
  @IsNotEmpty({ message: 'path must not be empty' })
  @MaxLength(32768, { message: 'path must be at most 32768 characters' })
  path!: string;
}
