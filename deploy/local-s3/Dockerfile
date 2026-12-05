# =============================================================================
#  Kho ảnh giả lập S3 cho MÁY PHÁT TRIỂN (docker-compose.yml ở thư mục gốc)
# -----------------------------------------------------------------------------
#  MinIO đã xoá image minio/minio và minio/mc khỏi Docker Hub (9/2026), nên
#  môi trường dev dùng s3rver — máy chủ S3 giả lập viết bằng Node, giống job e2e
#  trong CI. Chỉ dùng để phát triển và kiểm thử:
#    • khoá truy cập cố định S3RVER / S3RVER, không cấu hình được;
#    • không kiểm tra quyền khi đọc (ảnh mở được không cần đăng nhập — đúng như
#      bucket "public-read" mà back-end cần ở môi trường dev).
#  Production KHÔNG dùng tệp này: ảnh nằm trên Cloudflare R2 (deploy/cloud).
# =============================================================================
FROM node:22-alpine
RUN npm install -g s3rver@3.7.1 \
 && npm cache clean --force \
 && mkdir -p /data
EXPOSE 9000
