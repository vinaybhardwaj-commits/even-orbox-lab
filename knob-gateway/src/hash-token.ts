// Prints a new device token and its hash. Put the hash in the config; give the token to the device. The token is not stored anywhere else.
import { hashToken, newToken } from "./token.js";

const supplied = process.argv[2];
const token = supplied ?? newToken();
process.stdout.write(`${supplied ? "" : `token: ${token}\n`}tokenHash: ${hashToken(token)}\n`);
