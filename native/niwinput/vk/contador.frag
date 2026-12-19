#version 450
layout(set = 0, binding = 0) uniform sampler2D tx;
layout(location = 0) in vec2 t;
layout(location = 1) in vec4 c;
layout(location = 0) out vec4 o;
void main() { o = texture(tx, t) * c; }
