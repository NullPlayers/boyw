// API jalan di boyw.pages.dev/api/* (set binding & secret HANYA di Production)
import app from "../../worker/index.js";
export const onRequest = (ctx) => app.fetch(ctx.request, ctx.env, ctx);
