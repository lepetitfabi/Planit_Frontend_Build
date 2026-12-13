import { AppError } from './errors';

export function parseId(value: string | string[] | undefined, name = 'ID'): number {
  const n = typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Ungültige ${name}.`);
  }
  return n;
}
