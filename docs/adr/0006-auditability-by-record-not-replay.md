# Auditability comes from stored records, not deterministic replay

The PRD calls for a "deterministic" scheduler, but multi-threaded CP-SAT does not guarantee the same result twice, even with a fixed seed. We define auditability as storing every run's exact problem, settings, schema version, source snapshot and output, and we run the solver with a fixed seed without promising bit-for-bit replay. A single-thread mode can be turned on per run when exact reproduction matters, at the cost of speed.
