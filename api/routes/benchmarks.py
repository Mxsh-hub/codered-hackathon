"""Deterministic A/B and ablation benchmark runner and scorecard routes."""

from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends

from api.routes import get_session_manager, run_gateway_call
from api.schemas import BenchmarkRunRequest, BenchmarkScorecardResponse
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/benchmarks", tags=["benchmarks"])


@router.get("", response_model=List[BenchmarkScorecardResponse])
async def list_benchmarks(
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[BenchmarkScorecardResponse]:
    """List recent asynchronous benchmark jobs and scorecards."""
    return await run_gateway_call(manager.list_benchmarks())


@router.post("/run", response_model=BenchmarkScorecardResponse)
async def run_benchmark(
    req: BenchmarkRunRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> BenchmarkScorecardResponse:
    """Launch an asynchronous deterministic A/B or ablation benchmark job."""
    return await run_gateway_call(manager.start_benchmark(req))


@router.get("/{job_id}/scorecard", response_model=BenchmarkScorecardResponse)
async def get_benchmark_scorecard(
    job_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> BenchmarkScorecardResponse:
    """Retrieve status, KPI/safety results, and SHA-256 scorecard for a job."""
    return await run_gateway_call(manager.get_benchmark_scorecard(job_id))
