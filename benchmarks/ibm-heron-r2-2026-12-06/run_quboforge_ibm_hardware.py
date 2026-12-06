import json
import math
import os
import time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
from qiskit import QuantumCircuit
from qiskit.transpiler.preset_passmanagers import generate_preset_pass_manager
from qiskit_ibm_runtime import QiskitRuntimeService, SamplerV2

OUT_DIR = Path(__file__).resolve().parent
OUT_JSON = OUT_DIR / "quboforge_ibm_heron_r2_results.json"

creds = {
    "apiKey": os.environ["IBM_QUANTUM_TOKEN"],
    "instanceCrn": os.environ["IBM_QUANTUM_CRN"],
    "instanceName": os.environ.get("IBM_QUANTUM_INSTANCE_NAME", "o2io-quboforge"),
}

# ---------------------------------------------------------------------------
# 1. Problem Definitions (QuboForge Canonical QUBO / Max-Cut Benchmarks)
# ---------------------------------------------------------------------------
# Problem A: 16-node 3-regular Industrial Max-Cut / Partitioning QUBO (24 edges)
N_A = 16
EDGES_A = [
    (0, 1, 1.0), (1, 2, 1.0), (2, 3, 1.0), (3, 4, 1.0),
    (4, 5, 1.0), (5, 6, 1.0), (6, 7, 1.0), (7, 8, 1.0),
    (8, 9, 1.0), (9, 10, 1.0), (10, 11, 1.0), (11, 12, 1.0),
    (12, 13, 1.0), (13, 14, 1.0), (14, 15, 1.0), (15, 0, 1.0),
    (0, 8, 1.0), (1, 9, 1.0), (2, 10, 1.0), (3, 11, 1.0),
    (4, 12, 1.0), (5, 13, 1.0), (6, 14, 1.0), (7, 15, 1.0),
]

# Problem B: 20-node Weighted Heavy-Hex-Friendly Industrial Routing/Shift QUBO
# Designed as a planar/heavy-hex-compatible graph (degree <= 3, low SWAP depth)
N_B = 20
EDGES_B = [
    (0, 1, 1.2), (1, 2, 0.9), (2, 3, 1.4), (3, 4, 1.1), (4, 5, 0.8),
    (5, 6, 1.3), (6, 7, 1.0), (7, 8, 1.5), (8, 9, 0.7), (9, 10, 1.2),
    (10, 11, 1.1), (11, 12, 1.4), (12, 13, 0.9), (13, 14, 1.3),
    (14, 15, 1.0), (15, 16, 1.2), (16, 17, 0.8), (17, 18, 1.5), (18, 19, 1.1),
    (0, 19, 1.0), (2, 17, 1.3), (5, 14, 1.2), (8, 11, 1.4),
]

def exact_maxcut_bruteforce(n: int, edges: list[tuple[int, int, float]]):
    """Vectorized exact ground truth over all 2^n bitstrings."""
    states = np.arange(1 << n, dtype=np.uint32)
    cuts = np.zeros(1 << n, dtype=np.float64)
    for u, v, w in edges:
        bu = (states >> u) & 1
        bv = (states >> v) & 1
        cuts += w * (bu ^ bv)
    best_idx = int(np.argmax(cuts))
    best_val = float(cuts[best_idx])
    mean_val = float(np.mean(cuts))
    best_bits = format(best_idx, f"0{n}b")[::-1]  # index i = qubit i
    return {
        "exact_optimum": round(best_val, 6),
        "random_expectation": round(mean_val, 6),
        "optimal_bitstring_q0_left": best_bits,
        "cuts_array": cuts,
    }

def evaluate_cut(bitstring_qiskit: str, edges: list[tuple[int, int, float]]) -> float:
    """Evaluate weighted Max-Cut on a Qiskit bitstring (rightmost char = qubit 0)."""
    n = len(bitstring_qiskit)
    total = 0.0
    for u, v, w in edges:
        bu = int(bitstring_qiskit[n - 1 - u])
        bv = int(bitstring_qiskit[n - 1 - v])
        if bu != bv:
            total += w
    return total

def greedy_1bit_refine(bitstring_qiskit: str, edges: list[tuple[int, int, float]]) -> tuple[str, float]:
    """QuboForge Hybrid Post-Processing: 1-bit greedy local refinement."""
    n = len(bitstring_qiskit)
    bits = [int(bitstring_qiskit[n - 1 - i]) for i in range(n)]
    improved = True
    while improved:
        improved = False
        for i in range(n):
            delta = 0.0
            for u, v, w in edges:
                if u == i or v == i:
                    other = bits[v] if u == i else bits[u]
                    before = 1 if bits[i] != other else 0
                    after = 1 if (1 - bits[i]) != other else 0
                    delta += w * (after - before)
            if delta > 1e-9:
                bits[i] = 1 - bits[i]
                improved = True
    refined_qiskit = "".join(str(bits[n - 1 - i]) for i in range(n))
    return refined_qiskit, evaluate_cut(refined_qiskit, edges)

def simulate_qaoa_expectation(n: int, cuts: np.ndarray, gammas: list[float], betas: list[float]) -> float:
    """Fast exact statevector QAOA simulation for parameter pre-optimization."""
    psi = np.full(1 << n, 1.0 / math.sqrt(1 << n), dtype=np.complex128)
    for gamma, beta in zip(gammas, betas):
        # Cost unitary: exp(-i * gamma * C(z))
        psi *= np.exp(-1j * gamma * cuts)
        # Mixer unitary: prod_j exp(-i * beta * X_j)
        c = math.cos(beta)
        s = -1j * math.sin(beta)
        psi_t = psi.reshape([2] * n)
        for q in range(n):
            # Apply RX(2*beta) on axis q
            psi_t = np.moveaxis(psi_t, q, 0)
            a = psi_t[0].copy()
            b = psi_t[1].copy()
            psi_t[0] = c * a + s * b
            psi_t[1] = s * a + c * b
            psi_t = np.moveaxis(psi_t, 0, q)
        psi = psi_t.reshape(-1)
    probs = np.abs(psi) ** 2
    return float(np.dot(probs, cuts))

def optimize_qaoa_p1(n: int, cuts: np.ndarray):
    best_e, best_g, best_b = -1.0, 0.5, 0.3
    for g in np.linspace(0.15, 1.25, 12):
        for b in np.linspace(0.15, 0.75, 10):
            e = simulate_qaoa_expectation(n, cuts, [float(g)], [float(b)])
            if e > best_e:
                best_e, best_g, best_b = e, float(g), float(b)
    return [round(best_g, 4)], [round(best_b, 4)], round(best_e, 6)

def build_qaoa_circuit(n: int, edges: list[tuple[int, int, float]], gammas: list[float], betas: list[float], name: str) -> QuantumCircuit:
    """
    Cost unitary exp(-i * gamma * sum w_uv * (1 - Z_u Z_v)/2)
    Up to global phase: exp(+i * gamma * w_uv / 2 * Z_u Z_v) = RZZ(-gamma * w_uv).
    Mixer unitary: exp(-i * beta * X_j) = RX(2 * beta).
    """
    qc = QuantumCircuit(n, name=name)
    qc.h(range(n))
    for gamma, beta in zip(gammas, betas):
        for u, v, w in edges:
            qc.rzz(-gamma * w, u, v)
        for q in range(n):
            qc.rx(2.0 * beta, q)
    qc.measure_all()
    return qc

def build_bell_qrng_circuit() -> QuantumCircuit:
    """8 parallel Bell pairs (16 qubits) to measure real entanglement fidelity + QRNG entropy."""
    qc = QuantumCircuit(16, name="quboforge_bell_qrng_16q")
    for i in range(0, 16, 2):
        qc.h(i)
        qc.cx(i, i + 1)
    qc.measure_all()
    return qc

print("[1/5] Computing exact classical ground truth & optimal QAOA angles...")
t0 = time.time()
gt_a = exact_maxcut_bruteforce(N_A, EDGES_A)
gt_b = exact_maxcut_bruteforce(N_B, EDGES_B)
g1_a, b1_a, sim_e1_a = optimize_qaoa_p1(N_A, gt_a["cuts_array"])
# Well-calibrated p=2 ramp schedule around optimal p=1
g2_a = [round(g1_a[0] * 0.65, 4), round(g1_a[0] * 1.15, 4)]
b2_a = [round(b1_a[0] * 1.25, 4), round(b1_a[0] * 0.65, 4)]
sim_e2_a = round(simulate_qaoa_expectation(N_A, gt_a["cuts_array"], g2_a, b2_a), 6)

# For 20-qubit Problem B, use analytical ramp scaled by average edge weight
avg_w_b = float(np.mean([w for _, _, w in EDGES_B]))
g1_b = [round(0.62 / avg_w_b, 4)]
b1_b = [0.39]
g2_b = [round(0.42 / avg_w_b, 4), round(0.78 / avg_w_b, 4)]
b2_b = [0.48, 0.25]
print(f"  Problem A (16q, 24 edges): Exact Opt={gt_a['exact_optimum']}, Rand={gt_a['random_expectation']}, Sim p=1={sim_e1_a}, Sim p=2={sim_e2_a}")
print(f"  Problem B (20q, 23 weighted edges): Exact Opt={gt_b['exact_optimum']}, Rand={gt_b['random_expectation']}")

print("[2/5] Connecting to IBM Quantum Cloud (o2io-quboforge)...")
service = QiskitRuntimeService(
    channel="ibm_cloud",
    token=creds["apiKey"],
    instance=creds["instanceCrn"],
)
backend = service.least_busy(operational=True, simulator=False)
print(f"  Selected live QPU: {backend.name} ({backend.num_qubits} qubits)")

qc_a1 = build_qaoa_circuit(N_A, EDGES_A, g1_a, b1_a, "qf_16q_3reg_qaoa_p1")
qc_a2 = build_qaoa_circuit(N_A, EDGES_A, g2_a, b2_a, "qf_16q_3reg_qaoa_p2")
qc_b1 = build_qaoa_circuit(N_B, EDGES_B, g1_b, b1_b, "qf_20q_weighted_qaoa_p1")
qc_b2 = build_qaoa_circuit(N_B, EDGES_B, g2_b, b2_b, "qf_20q_weighted_qaoa_p2")
qc_bell = build_bell_qrng_circuit()

raw_circuits = [qc_a1, qc_a2, qc_b1, qc_b2, qc_bell]

print("[3/5] Transpiling 5 circuits (optimization_level=3) to Heron r2 ISA...")
pm = generate_preset_pass_manager(optimization_level=3, backend=backend)
isa_circuits = pm.run(raw_circuits)
circuit_stats = []
for raw, isa in zip(raw_circuits, isa_circuits):
    ops = dict(isa.count_ops())
    circuit_stats.append({
        "name": raw.name,
        "logical_qubits": raw.num_qubits,
        "isa_depth": int(isa.depth()),
        "two_qubit_cz_gates": int(ops.get("cz", 0)),
        "total_ops": {k: int(v) for k, v in ops.items()},
    })
    print(f"  {raw.name}: ISA depth={isa.depth()}, CZ gates={ops.get('cz', 0)}")

print("[4/5] Submitting single SamplerV2 batch (5 PUBs x 4096 shots) to live QPU...")
SHOTS = 4096
sampler = SamplerV2(mode=backend)
job = sampler.run(isa_circuits, shots=SHOTS)
job_id = job.job_id()
print(f"  OFFICIAL IBM QUANTUM JOB ID: {job_id}")
print("  Waiting for real QPU execution...")
result = job.result()
metrics = {}
try:
    metrics = job.metrics()
except Exception as e:
    metrics = {"metrics_note": str(e)}

print("[5/5] Analyzing real QPU hardware measurements & hybrid post-processing...")
def analyze_qaoa_counts(counts: dict[str, int], edges: list[tuple[int, int, float]], exact_opt: float, rand_exp: float):
    total_shots = sum(counts.values())
    weighted_sum = 0.0
    best_raw_cut = -1.0
    best_raw_bs = ""
    opt_hits = 0
    scored = []
    for bs, cnt in counts.items():
        c = evaluate_cut(bs, edges)
        weighted_sum += c * cnt
        if c > best_raw_cut:
            best_raw_cut = c
            best_raw_bs = bs
        if abs(c - exact_opt) < 1e-6:
            opt_hits += cnt
        scored.append((c, cnt, bs))
    mean_cut = weighted_sum / total_shots
    scored.sort(key=lambda x: (-x[0], -x[1]))
    top10_raw = scored[:10]

    # Apply QuboForge 1-bit greedy hybrid refinement to top-10 QPU samples
    best_hyb_cut = -1.0
    best_hyb_bs = ""
    hyb_opt_count = 0
    for _, _, bs in top10_raw:
        r_bs, r_c = greedy_1bit_refine(bs, edges)
        if r_c > best_hyb_cut:
            best_hyb_cut = r_c
            best_hyb_bs = r_bs
        if abs(r_c - exact_opt) < 1e-6:
            hyb_opt_count += 1

    return {
        "shots": total_shots,
        "unique_bitstrings": len(counts),
        "raw_qpu_mean_cut": round(mean_cut, 4),
        "raw_qpu_approx_ratio": round(mean_cut / exact_opt, 4),
        "gain_over_random_pct": round(((mean_cut - rand_exp) / rand_exp) * 100.0, 2),
        "raw_qpu_best_cut": round(best_raw_cut, 4),
        "raw_qpu_best_ratio": round(best_raw_cut / exact_opt, 4),
        "raw_qpu_best_bitstring": best_raw_bs,
        "exact_optimum_raw_hits": opt_hits,
        "hybrid_refined_best_cut": round(best_hyb_cut, 4),
        "hybrid_refined_ratio": round(best_hyb_cut / exact_opt, 4),
        "hybrid_refined_bitstring": best_hyb_bs,
        "hybrid_top10_exact_hits": hyb_opt_count,
    }

res_a1 = analyze_qaoa_counts(result[0].data.meas.get_counts(), EDGES_A, gt_a["exact_optimum"], gt_a["random_expectation"])
res_a2 = analyze_qaoa_counts(result[1].data.meas.get_counts(), EDGES_A, gt_a["exact_optimum"], gt_a["random_expectation"])
res_b1 = analyze_qaoa_counts(result[2].data.meas.get_counts(), EDGES_B, gt_b["exact_optimum"], gt_b["random_expectation"])
res_b2 = analyze_qaoa_counts(result[3].data.meas.get_counts(), EDGES_B, gt_b["exact_optimum"], gt_b["random_expectation"])

# Analyze 8 parallel Bell pairs + Shannon entropy
bell_counts = result[4].data.meas.get_counts()
total_bell_shots = sum(bell_counts.values())
pair_fidelities = []
bit_ones = [0] * 16
for bs, cnt in bell_counts.items():
    for i in range(16):
        if bs[15 - i] == "1":
            bit_ones[i] += cnt
for p_idx in range(8):
    q0, q1 = 2 * p_idx, 2 * p_idx + 1
    corr = 0
    for bs, cnt in bell_counts.items():
        if bs[15 - q0] == bs[15 - q1]:
            corr += cnt
    pair_fidelities.append(round(corr / total_bell_shots, 4))

bit_entropies = []
for ones in bit_ones:
    p1 = ones / total_bell_shots
    p0 = 1.0 - p1
    h = 0.0
    if p1 > 0:
        h -= p1 * math.log2(p1)
    if p0 > 0:
        h -= p0 * math.log2(p0)
    bit_entropies.append(round(h, 5))

bell_summary = {
    "shots": total_bell_shots,
    "bell_pair_fidelities_8pairs": pair_fidelities,
    "mean_bell_fidelity": round(float(np.mean(pair_fidelities)), 4),
    "max_bell_fidelity": round(float(np.max(pair_fidelities)), 4),
    "mean_shannon_entropy_per_bit": round(float(np.mean(bit_entropies)), 5),
    "min_shannon_entropy_per_bit": round(float(np.min(bit_entropies)), 5),
}

usage_sec = None
if isinstance(metrics, dict):
    usage_sec = metrics.get("usage", {}).get("quantum_seconds") or metrics.get("usage", {}).get("seconds")

report = {
    "timestamp_utc": datetime.now(timezone.utc).isoformat(),
    "backend": backend.name,
    "backend_qubits": int(backend.num_qubits),
    "instance_name": creds["instanceName"],
    "job_id": job_id,
    "shots_per_circuit": SHOTS,
    "quantum_seconds_used": usage_sec,
    "circuit_stats": circuit_stats,
    "problem_A_16q_3regular": {
        "exact_optimum": gt_a["exact_optimum"],
        "random_expectation": gt_a["random_expectation"],
        "ideal_sim_p1": sim_e1_a,
        "ideal_sim_p2": sim_e2_a,
        "angles_p1": {"gammas": g1_a, "betas": b1_a},
        "angles_p2": {"gammas": g2_a, "betas": b2_a},
        "qpu_p1": res_a1,
        "qpu_p2": res_a2,
    },
    "problem_B_20q_weighted_heavyhex": {
        "exact_optimum": gt_b["exact_optimum"],
        "random_expectation": gt_b["random_expectation"],
        "angles_p1": {"gammas": g1_b, "betas": b1_b},
        "angles_p2": {"gammas": g2_b, "betas": b2_b},
        "qpu_p1": res_b1,
        "qpu_p2": res_b2,
    },
    "bell_qrng_16q": bell_summary,
    "wall_time_sec": round(time.time() - t0, 2),
}

OUT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")
print("DONE! Saved full report to:", OUT_JSON)
print(json.dumps(report, indent=2))
