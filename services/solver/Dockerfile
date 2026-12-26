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

# SST sets the handler to the workspace path plus module, services.solver.handler.handler, but the package
# is copied in as solver/, so make services.solver (a namespace package) point at it.
RUN mkdir -p ${LAMBDA_TASK_ROOT}/services && ln -s ../solver ${LAMBDA_TASK_ROOT}/services/solver
