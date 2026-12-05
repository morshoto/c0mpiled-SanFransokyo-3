# Kepler Sector — Lunar Edge & Power Outpost

Kepler Sector covers 32 × 32 cells at 8 m per cell. Fifteen facilities share separate road, power, cooling, and optical/RF communications networks. **Edge Node A** and **Edge Node B** each have a cooling pump, radiator array, and optical relay serving lunar surface and deep-space missions that cannot run on Earth cloud due to the ~2.6-second Earth–Moon round-trip latency and narrow Earth downlinks. The habitat receives priority power and can transfer to a dedicated reserve while the main cooling circuit is under autonomous maintenance.

| Runbook target | Facility ID |
| --- | --- |
| Pump A and adjacent worksite | `pump-alpha` |
| FRU Parts Depot | `warehouse-1` |
| Grid Control | `switchboard-1` |

The scenario starts on the lunar day side with a visibility factor of 0.96. Solar elevation and azimuth vary with simulated time. A modeled terrain shadow reduces the available direct light during simulated seconds 720–800.

## Active lunar edge workloads

Nine seeded mission contracts across six lunar domains draw edge compute capacity (7 active at `t = 0`, totaling 301 units for default seed `20261205`, with two staggered arrivals later in the window).

| Contract ID | Mission workload | Domain | Why Earth cloud cannot substitute | Base demand |
| --- | --- | --- | --- | ---: |
| `contract-1` | Shackleton Ice-Mining Fleet | Robotics | 2.6 s Earth RTT prevents real-time LiDAR obstacle avoidance | 64 u |
| `contract-2` | Lunar Descent Hazard Radar | Navigation | Terminal landing guidance cannot wait for Earth round-trip | 56 u |
| `contract-3` | Farside Radio Array Correlator | Science | Raw radio stream exceeds Earth downlink bandwidth by 100× | 48 u |
| `contract-4` | Artemis Habitat Life-Support AI | Life support | Must stay autonomous through Earth-link blackouts | 44 u |
| `contract-5` | Cis-Lunar Optical Relay Routing | Optical relay | Local edge switching and compression for deep-space links | 38 u |
| `contract-6` | Regolith ISRU Oxygen Plant | ISRU plant | Closed-loop thermal & chemical control requires <50 ms latency | 29 u |
| `contract-7` | Polar Prospecting Rover Mesh | Robotics | Multi-rover shadowed-crater navigation without Earth LOS | 23 u |
| `contract-8` | Orbital Gateway Docking Compute | Navigation | Proximity telemetry fusion during lunar-orbit handoff | 13 u |
| `contract-9` | Solar Flare Dosimetry Forecast | Science | On-site particle burst classification for crew sheltering | 17 u |

## Physics and assumptions

The engine advances in fixed 0.2 s steps. It uses metres, seconds, watts, joules, and kelvin, with two 0.1 s thermal substeps per tick. The incident stream and mission demand stream use independent deterministic random number generators. All equipment ratings, environmental inputs, contract terms, and hazard rates below are scenario assumptions.

| Coefficient | Assumed value |
| --- | --- |
| Solar arrays | 695 m² and 605 m² aggregate panel area, 28% efficiency, fixed tilted panel normals |
| Switchboard and critical load | 460 kW main bus limit, 32 kW habitat, 4 kW for each of two optical relays, 1 kW for the FRU depot |
| Main battery | 50 kWh nominal, 72% initial charge, 95 kW charge, 410 kW discharge |
| Habitat reserve | 25 kWh nominal, 90% initial charge, 22 kW charge, 40 kW discharge |
| Battery conversion | 94% charging efficiency, 93% discharging efficiency |
| Edge nodes and relay limits | 240 and 120 rad-hardened edge node-equivalent units installed, 250 and 130 units of optical relay capacity |
| Pumps A and B | 8 kW and 4 kW electrically, with 65% of pump waste heat added to the edge node and 35% to the radiator node |
| Effective thermal capacitance | 151 and 110 kJ/K for edge nodes, 430 and 265 kJ/K for radiator nodes |
| Coolant conductance | 12.5 and 7.5 kW/K at full health, scaled by health and zero without a working pump and connected loop |
| Effective radiator area and emissivity | 565 and 315 m² aggregate radiator area, 0.90 emissivity |
| Radiative surroundings | 80% sky view factor at 3 K, 20% ground view factor at 265 K |
| Effective solar absorption | 2.8 and 1.6 m² at the edge nodes, 4.3 and 2.2 m² at the radiator nodes |
| Thermal protection | Warning at 336 K, 31% capacity at 343 K, shutdown at 358 K, cooldown hysteresis |
| Service restart | Field-verified FRU replacement, connected and powered coolant loop, protected habitat, and Edge Node A at or below 341 K |
| Rovers | 4 m/s limit, 2 kWh initial charge per rover, 1.8 kW driving, 0.4 kW work, 0.06 kW waiting |

Solar generation uses 1,361 W/m² before incidence, visibility, efficiency, and equipment health factors. The explicit two-node heat model counts delivered edge compute power as heat and computes net radiation from the fourth power of absolute temperature. The Stefan–Boltzmann constant is 5.670374419 × 10⁻⁸ W·m⁻²·K⁻⁴. Facility cells are map markers for aggregate systems such as deployed panel and radiator arrays. [NASA solar irradiance](https://earth.gsfc.nasa.gov/climate/projects/solar-irradiance/science), [NASA thermal control](https://www.nasa.gov/smallsat-institute/sst-soa/thermal-control/), [NIST CODATA constants](https://physics.nist.gov/cuu/pdf/wallet_2022.pdf)

## Seeded incident and autonomous FRU exchange

The first impact gap is sampled as `-log1p(-u) / λ`, with a scenario rate of `0.0001 s⁻¹` scaled by the displayed demo multiplier of 1,500. After another 240 s of exposure, subsequent gaps use a lower scenario rate of `0.000003 s⁻¹` and the same multiplier. The exposure schedule ends at 30 minutes. The rates are tuned for the demonstration. Seed `20261205` yields the first impact at tick 75, or 15.0 s. It reduces Pump A's conductance to 4.5% of its healthy value and exposes a flow anomaly to telemetry. Local diagnosis identifies the impact damage through a timed inspection.

The reference runbook isolates the pump with `GRID` and collects a pre-positioned spare FRU cartridge from the FRU Parts Depot with `CARGO`. `GRID` transfers the critical habitat load to its protected reserve route. `CARGO` hands off the module at the isolated worksite. `THERMAL` replaces the cartridge. `GRID` powers the cooling loop under test with Edge Node A held out of service. `INSPECTOR` verifies the result and `GRID` restores mission compute. The engine measures recovery against the affected contracts captured at incident time and requires the approved duration of stable service with protected habitat power.

Rovers reserve road cells and a worksite lease when working. One FRU spare follows `warehouse → reserved → cargo → field → installed`. The world starts with two spares. Installing one pre-positioned cooling-pump FRU cartridge costs **$4,800**—dramatically lower than human EVA servicing or spacecraft replacement. A lost lease or revoked authorization prevents an in-flight assignment from committing its operation.

## Business model & FRU lifecycle economics

One rad-hardened lunar edge node-equivalent consumes 1 kW at provisioned load. Seven active mission contracts request 301 units for the reference seed (`~$47.5M/yr` annualized outpost revenue run-rate), with later seeded arrivals and departures.

- **Service rate**: Delivered units accrue billable hours at **$18 per unit-hour**.
- **Mission SLA outage credits**: Unserved units accrue a **$12 per unit-hour** mission-delay credit.
- **Operating expenses**: Combines **$120 per simulated hour** autonomous outpost overhead and **$0.85 per delivered kWh**, excluding storage charging.
- **FRU spare module**: **$4,800** charged when `THERMAL` completes an authorized cartridge installation.
- **Outage accounting**: Outage time accumulates below 85% delivery. Net operating cash flow subtracts operating costs, mission SLA credits, and installed FRU parts from gross service revenue.

## Reference measurements

These measurements use seed `20261205` and the built-in `RULES` runbook. The inspector finishes the initial diagnosis at simulated second 23.0. The engine verifies the nominal runbook 69.0 s after diagnosis. The same runbook recovers in 74.6 s from a clone with a depot delay and 90.8 s with a road cell closed. All three cases used four rover roles and one $4,800 FRU cartridge.

| Metric at 180 s from the same initial state | Protection only | RULES recovery |
| --- | ---: | ---: |
| Delivered units at the final tick | 120 | 301 |
| Outage seconds | 156.2 | 60.0 |
| Unserved unit-hours | 6.9565 | 2.7563 |
| Gross service revenue | $145.68 | $221.29 |
| Mission SLA credits | $83.48 | $33.08 |
| Operating expenses | $15.13 | $18.63 |
| Installed FRU replacement cost | $0.00 | $4,800.00 |
| Net operating cash flow (180 s window) | $47.07 | −$4,630.42 |

Protection-only retains habitat power and shuts down damaged Edge Node A at simulated second 67.2, leaving 181 units of lunar mission capacity offline indefinitely. The `RULES` recovery verifies full service restoration at 92.0 s, saving **96.2 s** of outage and avoiding **$126.01** of combined revenue loss ($75.60) and SLA credits ($50.40) within the short 180 s demo window alone. Extrapolated at that measured avoidance rate (**$4,715.39/hr**):

- **FRU payback time**: **61.1 minutes** of continued lunar operations
- **24-hour avoided outage loss**: **$113,169** (**23.6×** the $4,800 FRU module cost)

For replay, retain the engine version, seed, initial state, runbook authorization, and each accepted command with its admission tick. The simulation tests verify that these inputs recover the same physical state, event sequence, and operating totals after a JSON checkpoint. Run `npm test -- packages/sim/src/sim.test.ts packages/factory/src/factory.test.ts` to check the conservation laws and recovery scenarios.
