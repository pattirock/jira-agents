import { graph } from "./graph.js";

const g = await graph.getGraphAsync();
console.log(g.drawMermaid());
