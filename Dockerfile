# 构建阶段：装全部依赖（含 TypeScript），编译出 dist/
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# 运行阶段：只装生产依赖，跑 HTTP 模式（手机远程连接用）
FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
ENV MCP_TRANSPORT=http
# 默认 7860：Hugging Face Spaces 的约定端口；Cloady / Render 等平台会注入自己的 PORT 覆盖它
ENV PORT=7860
EXPOSE 7860
CMD ["node", "dist/index.js"]
