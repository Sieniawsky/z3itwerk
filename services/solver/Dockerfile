# Used by SST for the Engine container. SST's built-in Python Dockerfile defaults to
# Python 3.11 and receives no build args, but the solver's dependencies need 3.12.
FROM public.ecr.aws/lambda/python:3.12 AS build

COPY requirements.txt ${LAMBDA_TASK_ROOT}/requirements.txt

# uv is mounted only for this step and is not part of the final image.
RUN --mount=from=ghcr.io/astral-sh/uv,source=/uv,target=/bin/uv \
  uv pip install -r requirements.txt --target ${LAMBDA_TASK_ROOT} --system --compile-bytecode

FROM public.ecr.aws/lambda/python:3.12

COPY --from=build ${LAMBDA_TASK_ROOT} ${LAMBDA_TASK_ROOT}
COPY . ${LAMBDA_TASK_ROOT}

# SST copies the project in whole and names the handler src.solver.handler.handler, but the solver's modules
# import each other as solver.*, so src/ must be on the import path too.
ENV PYTHONPATH=${LAMBDA_TASK_ROOT}/src
