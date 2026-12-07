FROM node:22-alpine AS build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
COPY backend/app/language_rules.json /app/backend/app/language_rules.json
RUN npm run build -- --mode render

FROM nginx:alpine
COPY --from=build /app/frontend/dist/ /usr/share/nginx/html/
COPY frontend/render-nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
