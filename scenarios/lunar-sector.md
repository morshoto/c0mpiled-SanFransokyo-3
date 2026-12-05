# Kepler Sector

Kepler Sector covers 32 × 32 cells at 8 m per cell. Fifteen facilities share separate road, power, cooling, and communications networks. Compute A and Compute B each have a pump, radiator, and relay. The habitat receives priority power and can transfer to a dedicated reserve while the main cooling circuit is under maintenance.

| Runbook target | Facility ID |
| --- | --- |
| Pump A and adjacent worksite | `pump-alpha` |
| Parts Depot | `warehouse-1` |
| Grid Control | `switchboard-1` |

The scenario starts on the lunar day side with a visibility factor of 0.96. Solar elevation and azimuth vary with simulated time. A modeled terrain shadow reduces the available direct light during simulated seconds 720–800.

## Physics and assumptions

The engine advances in fixed 0.2 s steps. It uses metres, seconds, watts, joules, and kelvin, with two 0.1 s thermal substeps per tick. The incident stream and customer stream use independent deterministic random number generators. All equipment ratings, environmental inputs, contract terms, and hazard rates below are scenario assumptions.

| Coefficient | Assumed value |
| --- | --- |
| Solar arrays | 695 m² and 605 m² aggregate panel area, 28% efficiency, fixed tilted panel normals |
| Switchboard and critical load | 460 kW main bus limit, 32 kW habitat, 4 kW for each of two relays, 1 kW for the depot |
| Main battery | 50 kWh nominal, 72% initial charge, 95 kW charge, 410 kW discharge |
| Habitat reserve | 25 kWh nominal, 90% initial charge, 22 kW charge, 40 kW discharge |
| Battery conversion | 94% charging efficiency, 93% discharging efficiency |
| Compute and relay limits | 240 and 120 accelerator-equivalent units installed, 250 and 130 units of relay capacity |
| Pumps A and B | 8 kW and 4 kW electrically, with 65% of pump waste heat added to the compute node and 35% to the radiator node |
| Effective thermal capacitance | 151 and 110 kJ/K for compute nodes, 430 and 265 kJ/K for radiator nodes |
| Coolant conductance | 12.5 and 7.5 kW/K at full health, scaled by health and zero without a working pump and connected loop |
| Effective radiator area and emissivity | 565 and 315 m² aggregate radiator area, 0.90 emissivity |
| Radiative surroundings | 80% sky view factor at 3 K, 20% ground view factor at 265 K |
| Effective solar absorption | 2.8 and 1.6 m² at the compute nodes, 4.3 and 2.2 m² at the radiator nodes |
| Thermal protection | Warning at 336 K, 31% capacity at 343 K, shutdown at 358 K, cooldown hysteresis |
| Service restart | Field-verified replacement, connected and powered coolant loop, protected habitat, and Compute A at or below 341 K |
| Rovers | 4 m/s limit, 2 kWh initial charge per rover, 1.8 kW driving, 0.4 kW work, 0.06 kW waiting |

Solar generation uses 1,361 W/m² before incidence, visibility, efficiency, and equipment health factors. The explicit two-node heat model counts delivered compute power as heat and computes net radiation from the fourth power of absolute temperature. The Stefan–Boltzmann constant is 5.670374419 × 10⁻⁸ W·m⁻²·K⁻⁴. Facility cells are map markers for aggregate systems such as deployed panel and radiator arrays. [NASA solar irradiance](https://earth.gsfc.nasa.gov/climate/projects/solar-irradiance/science), [NASA thermal control](https://www.nasa.gov/smallsat-institute/sst-soa/thermal-control/), [NIST CODATA constants](https://physics.nist.gov/cuu/pdf/wallet_2022.pdf)

## Seeded incident and local work

The first impact gap is sampled as `-log1p(-u) / λ`, with a scenario rate of `0.0001 s⁻¹` scaled by the displayed demo multiplier of 1,500. After another 240 s of exposure, subsequent gaps use a lower scenario rate of `0.000003 s⁻¹` and the same multiplier. The exposure schedule ends at 30 minutes. The rates are tuned for the demonstration. Seed `20261205` yields the first impact at tick 75, or 15.0 s. It reduces Pump A's conductance to 4.5% of its healthy value and exposes a flow anomaly to telemetry. Local diagnosis identifies the impact damage through a timed inspection.

The reference runbook isolates the pump with GRID and collects a spare from the parts depot with CARGO. GRID transfers the critical load to its protected reserve route. CARGO hands off the module at the isolated worksite. THERMAL replaces the cartridge. GRID powers the cooling loop under test with compute held out of service. INSPECTOR verifies the result and GRID restores compute. The engine measures recovery against the affected contracts captured at incident time and requires the approved duration of stable service with protected habitat power.

Rovers reserve road cells and a worksite lease when working. One spare follows `warehouse → reserved → cargo → field → installed`. The world starts with two spares. Replacement costs $32 when installed. A lost lease or revoked authorization prevents an in-flight assignment from committing its operation.

## Business model

One accelerator-equivalent consumes 1 kW at provisioned load. Seven active contracts request 301 units for the reference seed, with later seeded arrivals and departures. Delivered units accrue billable hours at $2 per unit-hour. Unserved units accrue a $0.30 credit per unit-hour. Operating cost combines $8 per simulated hour and $0.14 per delivered kWh, excluding storage charging. Outage time accumulates below 85% delivery. Net operating cash flow subtracts operating costs, service credits, and installed replacement parts from gross service revenue.

## Reference measurements

These measurements use seed `20261205` and the built-in RULES runbook. The inspector finishes the initial diagnosis at simulated second 23.0. The engine verifies the nominal runbook 69.0 s after diagnosis. The same runbook recovers in 74.6 s from a clone with a depot delay and 90.8 s with a road cell closed. All three cases used four rover roles and one $32 part.

| Metric at 180 s from the same initial state | Protection only | RULES recovery |
| --- | ---: | ---: |
| Delivered units at the final tick | 120 | 301 |
| Outage seconds | 156.2 | 60.0 |
| Unserved unit-hours | 6.9565 | 2.7563 |
| Gross service revenue | $16.19 | $24.59 |
| Installed replacement cost | $0.00 | $32.00 |
| Net operating cash flow | $12.20 | −$10.72 |

Protection-only retains habitat power and shuts down damaged Compute A at simulated second 67.2. The RULES test verifies service recovery at 92.0 s. The comparison window captures the short-term cost of the new part and the service benefit after restoration.

For replay, retain the engine version, seed, initial state, runbook authorization, and each accepted command with its admission tick. The simulation tests verify that these inputs recover the same physical state, event sequence, and operating totals after a JSON checkpoint. Run `npm test -- packages/sim/src/sim.test.ts packages/factory/src/factory.test.ts` to check the conservation laws and recovery scenarios.
