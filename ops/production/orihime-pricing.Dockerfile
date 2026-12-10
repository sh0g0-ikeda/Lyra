FROM public.ecr.aws/aws-cli/aws-cli@sha256:79f6b42c51f4a3666db5f387a68c997e68910d2f1224183381cf6f39e947bbb9 AS awscli
FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
COPY --from=awscli /usr/local/aws-cli /usr/local/aws-cli
RUN ln -s /usr/local/aws-cli/v2/current/bin/aws /usr/local/bin/aws && aws --version
WORKDIR /app
COPY ops/release/orihime-pricing.mjs ./ops/release/orihime-pricing.mjs
COPY ops/production/orihime-pricing-refresh.mjs ./ops/production/orihime-pricing-refresh.mjs
USER bun
ENTRYPOINT ["/usr/local/bin/bun", "/app/ops/production/orihime-pricing-refresh.mjs"]
CMD ["--execute"]
