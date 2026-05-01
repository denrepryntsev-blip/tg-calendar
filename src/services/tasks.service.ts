import { google, tasks_v1 } from 'googleapis';
import { getAuthForUser } from './auth.service.js';
import { ParsedTask } from '../types/index.js';

/**
 * Build a Tasks API client for a user. Returns undefined if not authorized.
 */
function tasksFor(userId: number): tasks_v1.Tasks | undefined {
  const auth = getAuthForUser(userId);
  if (!auth) return undefined;
  return google.tasks({ version: 'v1', auth });
}

/**
 * Return the default task list id ("@default"). Google supports multiple lists
 * but for v1 we use the primary one implicitly.
 */
const DEFAULT_TASK_LIST = '@default';

/**
 * Create a new task
 */
export async function createTask(
  userId: number,
  task: ParsedTask
): Promise<{ success: boolean; taskId?: string; task?: tasks_v1.Schema$Task; error?: string }> {
  const api = tasksFor(userId);
  if (!api) return { success: false, error: 'Не авторизовано' };

  try {
    const requestBody: tasks_v1.Schema$Task = {
      title: task.title,
      ...(task.notes ? { notes: task.notes } : {}),
      // Tasks API only supports date-precision due dates in RFC3339 at 00:00 UTC
      ...(task.due ? { due: toTasksDueFormat(task.due) } : {}),
    };
    const response = await api.tasks.insert({
      tasklist: DEFAULT_TASK_LIST,
      requestBody,
    });
    return {
      success: true,
      taskId: response.data.id || undefined,
      task: response.data,
    };
  } catch (error) {
    console.error('Create task failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create task',
    };
  }
}

/**
 * List tasks (open by default; include completed if requested)
 */
export async function listTasks(
  userId: number,
  options?: { showCompleted?: boolean; maxResults?: number }
): Promise<tasks_v1.Schema$Task[]> {
  const api = tasksFor(userId);
  if (!api) return [];

  try {
    const response = await api.tasks.list({
      tasklist: DEFAULT_TASK_LIST,
      showCompleted: options?.showCompleted ?? false,
      showHidden: false,
      maxResults: options?.maxResults ?? 50,
    });
    const items = response.data.items || [];
    // Sort: first by due (nulls last), then by title
    return items.sort((a, b) => {
      const da = a.due ? new Date(a.due).getTime() : Infinity;
      const db = b.due ? new Date(b.due).getTime() : Infinity;
      if (da !== db) return da - db;
      return (a.title ?? '').localeCompare(b.title ?? '');
    });
  } catch (error) {
    console.error('List tasks failed:', error);
    return [];
  }
}

/**
 * Mark a task completed
 */
export async function completeTask(
  userId: number,
  taskId: string
): Promise<{ success: boolean; error?: string }> {
  const api = tasksFor(userId);
  if (!api) return { success: false, error: 'Не авторизовано' };

  try {
    await api.tasks.patch({
      tasklist: DEFAULT_TASK_LIST,
      task: taskId,
      requestBody: { status: 'completed' },
    });
    return { success: true };
  } catch (error) {
    console.error('Complete task failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to complete task',
    };
  }
}

/**
 * Reopen a completed task (mark as needsAction)
 */
export async function reopenTask(
  userId: number,
  taskId: string
): Promise<{ success: boolean; error?: string }> {
  const api = tasksFor(userId);
  if (!api) return { success: false, error: 'Не авторизовано' };

  try {
    await api.tasks.patch({
      tasklist: DEFAULT_TASK_LIST,
      task: taskId,
      requestBody: { status: 'needsAction', completed: null },
    });
    return { success: true };
  } catch (error) {
    console.error('Reopen task failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to reopen task',
    };
  }
}

/**
 * Delete a task
 */
export async function deleteTask(
  userId: number,
  taskId: string
): Promise<{ success: boolean; error?: string }> {
  const api = tasksFor(userId);
  if (!api) return { success: false, error: 'Не авторизовано' };

  try {
    await api.tasks.delete({
      tasklist: DEFAULT_TASK_LIST,
      task: taskId,
    });
    return { success: true };
  } catch (error) {
    console.error('Delete task failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete task',
    };
  }
}

/**
 * Get a task by id
 */
export async function getTask(
  userId: number,
  taskId: string
): Promise<{ success: boolean; task?: tasks_v1.Schema$Task; error?: string }> {
  const api = tasksFor(userId);
  if (!api) return { success: false, error: 'Не авторизовано' };

  try {
    const response = await api.tasks.get({ tasklist: DEFAULT_TASK_LIST, task: taskId });
    return { success: true, task: response.data };
  } catch (error) {
    console.error('Get task failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to get task',
    };
  }
}

/**
 * Convert any ISO date string to the format Tasks API expects:
 * Google Tasks only honors the DATE portion and normalizes to 00:00 UTC.
 */
function toTasksDueFormat(isoDateOrDateTime: string): string {
  const datePart = isoDateOrDateTime.slice(0, 10); // YYYY-MM-DD
  return `${datePart}T00:00:00.000Z`;
}
