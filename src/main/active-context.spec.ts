import { describe, it, expect, vi } from 'vitest';
import { createActiveContext } from './active-context';

const p1 = { id: 'p1', name: 'Uno' };
const p2 = { id: 'p2', name: 'Dos' };

describe('createActiveContext (SPEC-0018 §4.1)', () => {
  it('arranca con el proyecto inicial o vacío', () => {
    expect(createActiveContext('p1').getProjectId()).toBe('p1');
    expect(createActiveContext().getProjectId()).toBe('');
  });

  it('cambia el proyecto y emite el evento con su origen', () => {
    const context = createActiveContext('p1');
    const listener = vi.fn();
    context.onChange(listener);
    context.setProject(p2, 'mcp');
    expect(context.getProjectId()).toBe('p2');
    expect(listener).toHaveBeenCalledWith({
      kind: 'project',
      projectId: 'p2',
      projectName: 'Dos',
      origin: 'mcp',
    });
  });

  it('con origen ui no emite si el proyecto no cambia', () => {
    const context = createActiveContext('p1');
    const listener = vi.fn();
    context.onChange(listener);
    context.setProject(p1, 'ui');
    expect(listener).not.toHaveBeenCalled();
  });

  it('con origen mcp emite aunque el proyecto no cambie', () => {
    const context = createActiveContext('p1');
    const listener = vi.fn();
    context.onChange(listener);
    context.setProject(p1, 'mcp');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('emite el cambio de entorno', () => {
    const context = createActiveContext('p1');
    const listener = vi.fn();
    context.onChange(listener);
    context.notifyEnvironment('p1', 'sandbox', 'mcp');
    expect(listener).toHaveBeenCalledWith({
      kind: 'environment',
      projectId: 'p1',
      environment: 'sandbox',
      origin: 'mcp',
    });
  });

  it('deja de notificar tras desuscribirse', () => {
    const context = createActiveContext('p1');
    const listener = vi.fn();
    const unsubscribe = context.onChange(listener);
    unsubscribe();
    context.setProject(p2, 'ui');
    expect(listener).not.toHaveBeenCalled();
  });
});
