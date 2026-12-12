import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { basename } from 'node:path';
import { DangerousOperation } from '@/common/decorators/metadata';
import { ValidationException } from '@/common/exceptions/app.exception';
import { RejectPrototypePollutionGuard } from '@/common/guards/reject-prototype-pollution.guard';
import type { IApiResponse } from '@/common/interceptors/transform.interceptor';
import {
  PLUGIN_ID_REGEX,
  type IPluginsCatalog,
} from '@/core/plugins/plugin-catalog.types';
import {
  ExecutePluginActionDto,
  PreviewPluginUninstallDto,
} from '@/plugins/dto/plugins.dto';
import type {
  IPluginInstallPreviewResponse,
  IPluginSandboxDocumentResponse,
  IPluginUninstallPreviewResponse,
} from '@/plugins/interfaces/plugins.types';
import { PluginsService } from '@/plugins/plugins.service';
import type { ISettingsSnapshot } from '@/settings/interfaces/settings.types';

export const MAX_PLUGIN_BINARY_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_BASE64_BINARY_UPLOAD_BYTES = 7 * 1024 * 1024;
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readBinaryUploadBody = (body: unknown): Buffer | null => {
  if (
    typeof body === 'string' ||
    Array.isArray(body) ||
    !Buffer.isBuffer(body)
  ) {
    return null;
  }
  if (body.byteLength > MAX_PLUGIN_BINARY_UPLOAD_BYTES) {
    throw new ValidationException(
      `Binary upload exceeds ${MAX_PLUGIN_BINARY_UPLOAD_BYTES} bytes`,
    );
  }
  return body;
};

const decodePluginUploadHeaderFileName = (req: Request): string => {
  const raw = req.header('x-plugin-filename');
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ValidationException(
      'Missing x-plugin-filename header for binary upload',
    );
  }
  let decoded = raw.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep trimmed header string if percent-encoding is partial
  }
  const clean = basename(decoded)
    .replace(/[\r\n\0]/g, '')
    .trim();
  if (!clean || clean.length > 255) {
    throw new ValidationException(
      'Invalid x-plugin-filename header for binary upload',
    );
  }
  return clean;
};

const decodeStrictBase64 = (
  raw: unknown,
  fieldName: string,
  maxBytes = MAX_BASE64_BINARY_UPLOAD_BYTES,
): Buffer => {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ValidationException(
      `${fieldName} must be a non-empty base64 string`,
    );
  }
  const normalized = raw.replace(/\s+/g, '');
  if (!BASE64_REGEX.test(normalized) || normalized.length % 4 !== 0) {
    throw new ValidationException(`${fieldName} is not valid base64`);
  }
  const buffer = Buffer.from(normalized, 'base64');
  if (buffer.length === 0) {
    throw new ValidationException(`${fieldName} decoded to an empty payload`);
  }
  if (buffer.length > maxBytes) {
    throw new ValidationException(
      `Decoded ${fieldName} exceeds ${maxBytes} bytes; upload payloads larger than 7 MiB using application/octet-stream`,
    );
  }
  return buffer;
};

@ApiTags('settings')
@UseGuards(RejectPrototypePollutionGuard)
@Controller('settings/plugins')
export class PluginsController {
  constructor(private readonly pluginsService: PluginsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Discover and validate local plugin manifests (sandboxed-web mode)',
  })
  async getPlugins(): Promise<IApiResponse<IPluginsCatalog>> {
    return {
      statusCode: 200,
      message: 'Plugin catalog retrieved successfully',
      data: await this.pluginsService.getPluginsCatalog(),
    };
  }

  @Post('install/preview')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Preview installing a plugin from an uploaded file (octet-stream or base64) or remote URL',
  })
  async previewPluginInstall(
    @Req() req: Request,
  ): Promise<IApiResponse<IPluginInstallPreviewResponse>> {
    let preview: IPluginInstallPreviewResponse;
    const binaryBody = readBinaryUploadBody(req.body);
    if (binaryBody !== null) {
      const fileName = decodePluginUploadHeaderFileName(req);
      preview = await this.pluginsService.previewPluginInstallFromFile(
        fileName,
        binaryBody,
      );
    } else if (isPlainRecord(req.body)) {
      const allowedKeys = new Set(['url', 'fileName', 'contentBase64']);
      for (const key of Object.getOwnPropertyNames(req.body)) {
        if (!allowedKeys.has(key)) {
          throw new ValidationException(
            `Unknown field "${key}" in plugin install preview request`,
          );
        }
      }
      const hasUrl = req.body.url !== undefined;
      const hasFile =
        req.body.fileName !== undefined || req.body.contentBase64 !== undefined;
      if (hasUrl && hasFile) {
        throw new ValidationException(
          'Provide either "url" or "fileName"+"contentBase64", not both',
        );
      }
      if (hasUrl) {
        if (typeof req.body.url !== 'string' || req.body.url.length > 2048) {
          throw new ValidationException(
            '"url" must be a string <= 2048 characters',
          );
        }
        preview = await this.pluginsService.previewPluginInstallFromUrl(
          req.body.url,
        );
      } else if (hasFile) {
        if (
          typeof req.body.fileName !== 'string' ||
          !req.body.fileName.trim() ||
          req.body.fileName.length > 255
        ) {
          throw new ValidationException(
            '"fileName" must be a non-empty string <= 255 characters',
          );
        }
        const buffer = decodeStrictBase64(
          req.body.contentBase64,
          'contentBase64',
        );
        preview = await this.pluginsService.previewPluginInstallFromFile(
          req.body.fileName,
          buffer,
        );
      } else {
        throw new ValidationException(
          'Plugin install preview requires a URL or uploaded plugin package',
        );
      }
    } else {
      throw new ValidationException(
        'Invalid plugin install preview request body',
      );
    }

    return {
      statusCode: 200,
      message: 'Plugin install preview generated successfully',
      data: preview,
    };
  }

  @Post('install')
  @HttpCode(200)
  @DangerousOperation(
    'Install plugin package with safe extraction, SSRF checks & audit log',
  )
  @ApiOperation({
    summary:
      'Execute a previewed plugin installation after explicit confirmation',
  })
  async executePluginInstall(
    @Body() dto: ExecutePluginActionDto,
  ): Promise<IApiResponse<ISettingsSnapshot>> {
    return {
      statusCode: 200,
      message: 'Plugin installed successfully',
      data: await this.pluginsService.executePluginInstall(dto),
    };
  }

  @Post('uninstall/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview uninstalling an installed or preinstalled plugin',
  })
  async previewPluginUninstall(
    @Body() dto: PreviewPluginUninstallDto,
  ): Promise<IApiResponse<IPluginUninstallPreviewResponse>> {
    if (
      typeof dto?.pluginId !== 'string' ||
      !PLUGIN_ID_REGEX.test(dto.pluginId)
    ) {
      throw new ValidationException('Invalid pluginId');
    }
    return {
      statusCode: 200,
      message: 'Plugin uninstall preview generated successfully',
      data: await this.pluginsService.previewPluginUninstall(dto.pluginId),
    };
  }

  @Post('uninstall')
  @HttpCode(200)
  @DangerousOperation('Uninstall plugin package from disk with audit log')
  @ApiOperation({
    summary: 'Execute a previewed plugin uninstall after explicit confirmation',
  })
  async executePluginUninstall(
    @Body() dto: ExecutePluginActionDto,
  ): Promise<IApiResponse<ISettingsSnapshot>> {
    return {
      statusCode: 200,
      message: 'Plugin uninstalled successfully',
      data: await this.pluginsService.executePluginUninstall(dto),
    };
  }

  @Post('restore-defaults')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restore preinstalled default plugins (such as wallpaper-engine)',
  })
  async restoreDefaultPlugins(): Promise<IApiResponse<ISettingsSnapshot>> {
    return {
      statusCode: 200,
      message: 'Default plugins restored successfully',
      data: await this.pluginsService.restoreDefaultPlugins(),
    };
  }

  @Post('wallpaper-media')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Upload custom image/video wallpaper asset directly to the wallpaper-engine plugin',
  })
  async uploadWallpaperMedia(
    @Req() req: Request,
  ): Promise<IApiResponse<ISettingsSnapshot>> {
    let fileName: string;
    let buffer: Buffer;
    const binaryBody = readBinaryUploadBody(req.body);
    if (binaryBody !== null) {
      fileName = decodePluginUploadHeaderFileName(req);
      buffer = binaryBody;
    } else if (isPlainRecord(req.body)) {
      const allowedKeys = new Set(['fileName', 'contentBase64']);
      for (const key of Object.getOwnPropertyNames(req.body)) {
        if (!allowedKeys.has(key)) {
          throw new ValidationException(
            `Unknown field "${key}" in wallpaper media upload`,
          );
        }
      }
      if (
        typeof req.body.fileName !== 'string' ||
        !req.body.fileName.trim() ||
        req.body.fileName.length > 255
      ) {
        throw new ValidationException(
          '"fileName" must be a non-empty string <= 255 characters',
        );
      }
      fileName = req.body.fileName;
      buffer = decodeStrictBase64(req.body.contentBase64, 'contentBase64');
    } else {
      throw new ValidationException('Invalid wallpaper media upload payload');
    }

    return {
      statusCode: 200,
      message: 'Wallpaper media uploaded successfully',
      data: await this.pluginsService.uploadWallpaperMedia(fileName, buffer),
    };
  }

  @Get(':pluginId/sandbox-document')
  @ApiOperation({
    summary:
      'Build self-contained HTML document with CSP for sandboxed web-wallpaper iframe',
  })
  async getPluginSandboxDocument(
    @Param('pluginId') pluginId: string,
  ): Promise<IApiResponse<IPluginSandboxDocumentResponse>> {
    if (!PLUGIN_ID_REGEX.test(pluginId)) {
      throw new ValidationException('Invalid plugin id');
    }
    return {
      statusCode: 200,
      message: 'Plugin sandbox document retrieved successfully',
      data: await this.pluginsService.getPluginSandboxDocument(pluginId),
    };
  }

  @Get(':pluginId/assets/{*assetPath}')
  @ApiOperation({
    summary: 'Stream a validated non-HTML asset owned by an installed plugin',
  })
  async getPluginAsset(
    @Param('pluginId') pluginId: string,
    @Param('assetPath') assetPathParam: string | string[],
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const relativePath = Array.isArray(assetPathParam)
      ? assetPathParam.join('/')
      : (assetPathParam ?? '');
    const asset = await this.pluginsService.getPluginAsset(
      pluginId,
      relativePath,
    );
    response.setHeader('Content-Type', asset.contentType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    if (
      asset.contentType.includes('svg') ||
      asset.contentType.startsWith('text/')
    ) {
      response.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; sandbox",
      );
    }
    return new StreamableFile(asset.stream);
  }
}
