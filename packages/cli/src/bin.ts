#!/usr/bin/env node
import { main } from "./program.js";

const code = await main(process.argv);
// Let pending output flush; long-running commands (dev) never get here until they exit.
process.exitCode = code;
