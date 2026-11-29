import { NotFoundException } from '@/common/exceptions/app.exception';

describe('AppException hierarchy', () => {
  it('supports optional details on NotFoundException while preserving default undefined details', () => {
    const plain = new NotFoundException('Project');
    expect(plain.statusCode).toBe(404);
    expect(plain.code).toBe('NOT_FOUND');
    expect(plain.message).toBe('Project not found');
    expect(plain.details).toBeUndefined();

    const withId = new NotFoundException('Project', 'abc');
    expect(withId.message).toBe('Project with ID abc not found');
    expect(withId.details).toBeUndefined();

    const withDetails = new NotFoundException('Project directory', undefined, {
      reason: 'PROJECT_DIR_MISSING',
    });
    expect(withDetails.statusCode).toBe(404);
    expect(withDetails.code).toBe('NOT_FOUND');
    expect(withDetails.message).toBe('Project directory not found');
    expect(withDetails.details).toEqual({ reason: 'PROJECT_DIR_MISSING' });
  });
});
