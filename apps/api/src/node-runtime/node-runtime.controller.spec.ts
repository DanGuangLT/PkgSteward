import 'reflect-metadata';
import { instanceToPlain } from 'class-transformer';
import {
  ManagerCommandSuggestionEntity,
  NodeManagerInfoEntity,
  NodeRuntimeOverviewEntity,
  NodeRuntimeSummaryCountsEntity,
  ProjectNodeCompatibilityEntity,
  ProjectNodeRequirementEntity,
  ProjectNodeRuntimeDetailEntity,
} from '@/node-runtime/entities/node-runtime.entity';
import type {
  INodeRuntimeOverview,
  IProjectNodeRuntimeDetail,
} from '@/node-runtime/interfaces/node-runtime.types';
import { NodeRuntimeController } from '@/node-runtime/node-runtime.controller';
import type { NodeRuntimeService } from '@/node-runtime/node-runtime.service';

describe('NodeRuntimeController', () => {
  const overviewPayload: INodeRuntimeOverview = {
    activeNodeVersion: '24.0.0',
    activeVersionSupported: true,
    checkedAt: '2026-12-12T00:00:00.000Z',
    scanId: '11111111-1111-4111-8111-111111111111',
    skippedDriftedCount: 0,
    managers: [
      {
        id: 'fnm',
        label: 'fnm',
        detected: true,
        activeVersion: '24.0.0',
        installedVersions: ['24.0.0'],
      },
    ],
    installedVersions: ['24.0.0'],
    counts: {
      total: 1,
      compatible: 1,
      mismatch: 0,
      unknown: 0,
      undeclared: 0,
    },
    projects: [
      {
        path: 'D:\\Projects\\app',
        name: 'app',
        status: 'compatible',
        manifestState: 'ok',
        activeNodeVersion: '24.0.0',
        effectiveRequirement: {
          source: 'package.json#engines.node',
          raw: '>=22.18',
          normalizedRange: '>=22.18.0',
          suggestedVersion: '22.18.0',
        },
        requirements: [
          {
            source: 'package.json#engines.node',
            raw: '>=22.18',
            normalizedRange: '>=22.18.0',
            suggestedVersion: '22.18.0',
          },
        ],
        matchedInstalledVersion: '24.0.0',
        suggestedVersion: '22.18.0',
        commands: [
          {
            managerId: 'fnm',
            managerLabel: 'fnm',
            targetVersion: '22.18.0',
            alreadyInstalled: false,
            installCommand: 'fnm install 22.18.0',
            switchCommand: 'fnm use 22.18.0',
          },
        ],
      },
    ],
  };

  const detailPayload: IProjectNodeRuntimeDetail = {
    checkedAt: '2026-12-12T00:00:00.000Z',
    activeNodeVersion: '24.0.0',
    activeVersionSupported: true,
    managers: overviewPayload.managers,
    project: overviewPayload.projects[0],
  };

  let service: {
    getOverview: jest.Mock<Promise<INodeRuntimeOverview>, [boolean?]>;
    getProjectDetail: jest.Mock<Promise<IProjectNodeRuntimeDetail>, [string]>;
  };
  let controller: NodeRuntimeController;

  beforeEach(() => {
    service = {
      getOverview: jest.fn<Promise<INodeRuntimeOverview>, [boolean?]>(() =>
        Promise.resolve(overviewPayload),
      ),
      getProjectDetail: jest.fn<Promise<IProjectNodeRuntimeDetail>, [string]>(
        () => Promise.resolve(detailPayload),
      ),
    };
    controller = new NodeRuntimeController(
      service as unknown as NodeRuntimeService,
    );
  });

  it('hydrates NodeRuntimeOverviewEntity and nested entities inside controller responses', async () => {
    const response = await controller.getOverview({ refresh: true });

    expect(service.getOverview).toHaveBeenCalledWith(true);
    expect(response.statusCode).toBe(200);
    const data = response.data!;
    expect(data).toBeInstanceOf(NodeRuntimeOverviewEntity);
    expect(data.managers[0]).toBeInstanceOf(NodeManagerInfoEntity);
    expect(data.counts).toBeInstanceOf(NodeRuntimeSummaryCountsEntity);
    expect(data.projects[0]).toBeInstanceOf(ProjectNodeCompatibilityEntity);
    expect(data.projects[0].effectiveRequirement).toBeInstanceOf(
      ProjectNodeRequirementEntity,
    );
    expect(data.projects[0].requirements[0]).toBeInstanceOf(
      ProjectNodeRequirementEntity,
    );
    expect(data.projects[0].commands[0]).toBeInstanceOf(
      ManagerCommandSuggestionEntity,
    );
    expect(instanceToPlain(data)).toEqual(overviewPayload);
  });

  it('hydrates ProjectNodeRuntimeDetailEntity inside controller responses', async () => {
    const response = await controller.getProjectDetail({
      path: 'D:\\Projects\\app',
    });

    expect(service.getProjectDetail).toHaveBeenCalledWith('D:\\Projects\\app');
    expect(response.statusCode).toBe(200);
    const data = response.data!;
    expect(data).toBeInstanceOf(ProjectNodeRuntimeDetailEntity);
    expect(data.managers[0]).toBeInstanceOf(NodeManagerInfoEntity);
    expect(data.project).toBeInstanceOf(ProjectNodeCompatibilityEntity);
    expect(data.project.effectiveRequirement).toBeInstanceOf(
      ProjectNodeRequirementEntity,
    );
    expect(instanceToPlain(data)).toEqual(detailPayload);
  });
});
