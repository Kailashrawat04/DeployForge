FROM postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325
RUN apk add --no-cache nodejs
COPY scripts/backup.mjs /opt/backup.mjs
USER 70:70
ENTRYPOINT ["node","/opt/backup.mjs"]
CMD ["schedule"]
