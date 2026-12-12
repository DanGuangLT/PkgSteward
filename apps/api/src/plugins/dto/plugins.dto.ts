import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PLUGIN_ID_REGEX } from '@/config/settings-schema';

export class ExecutePluginActionDto {
  @IsUUID()
  previewId!: string;

  @IsBoolean()
  confirm!: boolean;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  acknowledgedRisks?: string[];
}

export class PreviewPluginUrlInstallDto {
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  url?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  fileName?: string;

  @IsString()
  @IsOptional()
  contentBase64?: string;
}

export class PreviewPluginFileInstallDto {
  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsString()
  contentBase64!: string;
}

export class PreviewPluginUninstallDto {
  @IsString()
  @Matches(PLUGIN_ID_REGEX)
  pluginId!: string;
}

export class UploadWallpaperMediaDto {
  @IsString()
  @IsOptional()
  @MaxLength(255)
  fileName?: string;

  @IsString()
  @IsOptional()
  contentBase64?: string;
}
