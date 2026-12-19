#version 450
// caixa do contador: posição em -1..1 (y para cima, como no Direct3D), letra e cor
layout(location = 0) in vec2 p;
layout(location = 1) in vec2 t;
layout(location = 2) in vec4 c;
layout(location = 0) out vec2 ot;
layout(location = 1) out vec4 oc;
void main() { gl_Position = vec4(p.x, -p.y, 0.0, 1.0); ot = t; oc = c; }
