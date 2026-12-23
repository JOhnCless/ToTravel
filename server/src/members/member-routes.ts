import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  createAuthorizeHook,
  requiredAuthContext,
  type Authenticator,
} from '../auth/auth-routes.js';
import { AuthError } from '../auth/errors.js';
import type { MemberService } from './member-service.js';

export type MemberRoutesService = Pick<
  MemberService,
  | 'createInvitation'
  | 'apply'
  | 'listPending'
  | 'respond'
  | 'revoke'
  | 'listMembers'
  | 'leaveTrip'
  | 'transferOwnership'
  | 'removeMember'
>;

const tripParamsSchema = z.object({ tripId: z.string().uuid() }).strict();
const invitationParamsSchema = z.object({ invitationId: z.string().uuid() }).strict();
const memberParamsSchema = tripParamsSchema.extend({ membershipId: z.string().uuid() }).strict();
const applySchema = z.object({ token: z.string().min(1).max(128) }).strict();
const respondSchema = z.object({ decision: z.enum(['approved', 'rejected']) }).strict();
const ownerTransferSchema = z.object({ membershipId: z.string().uuid() }).strict();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AuthError('INVALID_REQUEST', '请求参数不正确', 400);
  }
  return result.data;
}

export function registerMemberRoutes(
  app: FastifyInstance,
  auth: Authenticator,
  members: MemberRoutesService,
): void {
  const authorize = createAuthorizeHook(auth);

  app.post('/trips/:tripId/invitations', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParamsSchema, request.params);
    const user = requiredAuthContext(request).user;
    return reply.code(201).send(await members.createInvitation(user.id, tripId));
  });

  app.post('/invitations/apply', { preHandler: authorize }, async (request, reply) => {
    const { token } = parse(applySchema, request.body);
    const user = requiredAuthContext(request).user;
    return reply.code(201).send(await members.apply(user.id, token));
  });

  app.get('/trips/:tripId/invitations', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParamsSchema, request.params);
    parse(z.object({ status: z.literal('pending').default('pending') }).strict(), request.query);
    const user = requiredAuthContext(request).user;
    return reply.send({ data: await members.listPending(user.id, tripId) });
  });

  app.post(
    '/invitations/:invitationId/respond',
    { preHandler: authorize },
    async (request, reply) => {
      const { invitationId } = parse(invitationParamsSchema, request.params);
      const { decision } = parse(respondSchema, request.body);
      const user = requiredAuthContext(request).user;
      return reply.send(await members.respond(user.id, invitationId, decision, request.id));
    },
  );

  app.post(
    '/invitations/:invitationId/revoke',
    { preHandler: authorize },
    async (request, reply) => {
      const { invitationId } = parse(invitationParamsSchema, request.params);
      const user = requiredAuthContext(request).user;
      return reply.send(await members.revoke(user.id, invitationId, request.id));
    },
  );

  app.get('/trips/:tripId/members', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParamsSchema, request.params);
    const user = requiredAuthContext(request).user;
    return reply.send({ data: await members.listMembers(user.id, tripId) });
  });

  app.post('/trips/:tripId/leave', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParamsSchema, request.params);
    const user = requiredAuthContext(request).user;
    await members.leaveTrip(user.id, tripId, request.id);
    return reply.code(204).send();
  });

  app.post('/trips/:tripId/owner-transfer', { preHandler: authorize }, async (request, reply) => {
    const { tripId } = parse(tripParamsSchema, request.params);
    const { membershipId } = parse(ownerTransferSchema, request.body);
    const user = requiredAuthContext(request).user;
    await members.transferOwnership(user.id, tripId, membershipId, request.id);
    return reply.code(204).send();
  });

  app.delete(
    '/trips/:tripId/members/:membershipId',
    { preHandler: authorize },
    async (request, reply) => {
      const { tripId, membershipId } = parse(memberParamsSchema, request.params);
      const user = requiredAuthContext(request).user;
      await members.removeMember(user.id, tripId, membershipId, request.id);
      return reply.code(204).send();
    },
  );
}
