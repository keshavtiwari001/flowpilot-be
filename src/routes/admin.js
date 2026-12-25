import { Router } from "express";
import { z } from "zod";

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const updateStatusSchema = z.object({
  status: z.enum(["active", "disabled"]),
});

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createAdminRouter(adminService, { requireAuth, requireRole }) {
  const router = Router();

  router.use(requireAuth, requireRole("admin"));

  router.get(
    "/users",
    asyncRoute(async (req, res) => {
      const { page, limit } = paginationSchema.parse(req.query);
      const data = await adminService.listUsers({ page, limit });
      res.status(200).json(data);
    })
  );

  router.patch(
    "/users/:id",
    asyncRoute(async (req, res) => {
      const { status } = updateStatusSchema.parse(req.body);
      const user = await adminService.setUserStatus(req.user, req.params.id, status);
      res.status(200).json({ user });
    })
  );

  return router;
}
