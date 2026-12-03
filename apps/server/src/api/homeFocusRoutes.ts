import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db/connection.js';
import type { Issue } from '@agentboard/shared';
import { resolveActor } from '../services/permission.js';
import {
  addHomeFocus,
  listHomeFocus,
  listHomeFocusCandidates,
  removeHomeFocus,
  reorderHomeFocus,
  type HomeFocusDeps,
} from '../services/homeFocus.js';
import { ValidationError } from '../errors.js';

const addSchema = z.object({ issue_id: z.string().min(1) });
const orderSchema = z.object({ issue_ids: z.array(z.string().min(1)) });

export interface HomeFocusRouterDeps extends HomeFocusDeps {
  locateIssue: (issueId: string) => { db: Db; value: Issue } | null;
}

function zodInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ValidationError(`参数不合法：${first?.path.join('.') || '(body)'} ${first?.message ?? ''}`.trim());
  }
  return result.data;
}

export function createHomeFocusRouter(deps: HomeFocusRouterDeps): Router {
  const router = Router();

  router.get('/', (req, res) => {
    res.json({ items: listHomeFocus(deps, resolveActor(req)) });
  });

  router.get('/candidates', (req, res) => {
    res.json({ items: listHomeFocusCandidates(deps, resolveActor(req)) });
  });

  router.post('/', (req, res) => {
    const body = zodInput(addSchema, req.body);
    const item = addHomeFocus(deps, { actorId: resolveActor(req), issueId: body.issue_id });
    res.status(201).json({ item });
  });

  router.delete('/:issueId', (req, res) => {
    res.json(removeHomeFocus(deps.db, resolveActor(req), String(req.params.issueId)));
  });

  router.put('/order', (req, res) => {
    const body = zodInput(orderSchema, req.body);
    reorderHomeFocus(deps.db, resolveActor(req), body.issue_ids);
    res.json({ items: listHomeFocus(deps, resolveActor(req)) });
  });

  return router;
}
