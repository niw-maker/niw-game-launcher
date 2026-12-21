// Niw Input — camada Vulkan do overlay (contador de FPS dentro de jogos Vulkan).
//
// É uma "camada" oficial do Vulkan (como o MangoHud e o OBS usam): o launcher a liga só nos jogos que ele
// abre, pela variável VK_ADD_IMPLICIT_LAYER_PATH apontando para o niwvk.json; nada é gravado no registro.
// A camada fica entre o jogo e o driver e, a cada vkQueuePresentKHR, desenha o contador na imagem que vai
// para a tela (render pass com LOAD por cima do quadro do jogo), antes de repassar o Present.
// Mesmas variáveis da DLL: NIWINPUT_FPS, NIWINPUT_FPS_POS, NIWINPUT_LOG, NIWINPUT_OVERLAY_FOTO. Shift+F2.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vulkan/vulkan.h>
#include <vulkan/vk_layer.h>
#include "vk/contador_vs.h"
#include "vk/contador_fs.h"

static WCHAR g_log[MAX_PATH];
static int opt_log = 1;

static void logf_(const char *fmt, ...) {
    if (!opt_log || !g_log[0]) return;
    HANDLE f = CreateFileW(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    char buf[1024];
    SYSTEMTIME t; GetLocalTime(&t);
    int n = sprintf_s(buf, sizeof buf, "%04d-%02d-%02d %02d:%02d:%02d [%lu] ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, GetCurrentProcessId());
    va_list a; va_start(a, fmt);
    n += vsprintf_s(buf + n, sizeof buf - n, fmt, a);
    va_end(a);
    buf[n++] = '\r'; buf[n++] = '\n';
    DWORD w; WriteFile(f, buf, n, &w, NULL);
    CloseHandle(f);
}
static int envInt(const WCHAR *n, int padrao) { WCHAR v[32]; return GetEnvironmentVariableW(n, v, 32) ? _wtoi(v) : padrao; }

#include "texto.c"

static CRITICAL_SECTION g_cs;
static volatile DWORD g_ultimoDesenho; // GetTickCount do último quadro desenhado pela camada

// a DLL do Niw Input pergunta isto: só deixa de desenhar pela DXGI se a camada estiver desenhando de verdade
// (jogos DirectX que carregam o Vulkan só para consultar a placa, como os da Unity, também carregam a camada)
__declspec(dllexport) DWORD WINAPI NiwVkUltimoQuadro(void) { return g_ultimoDesenho; }
static int g_fotoFeita;
#define CHAVE(h) (*(void **)(h)) // tabela do loader: igual para o objeto e tudo que nasce dele

// ---------------------------------------------------------------- instâncias
typedef struct {
    void *chave; VkInstance inst;
    PFN_vkGetInstanceProcAddr gipa;
    PFN_vkDestroyInstance DestroyInstance;
    PFN_vkGetPhysicalDeviceMemoryProperties GetPhysicalDeviceMemoryProperties;
    PFN_vkGetPhysicalDeviceQueueFamilyProperties GetPhysicalDeviceQueueFamilyProperties;
} Inst;
static Inst g_inst[8];

static Inst *instDe(void *chave) { for (int i = 0; i < 8; i++) if (g_inst[i].chave == chave) return &g_inst[i]; return NULL; }

// ---------------------------------------------------------------- dispositivos
#define F(n) PFN_vk##n n
typedef struct {
    void *chave; VkDevice dev; VkPhysicalDevice fis; Inst *inst;
    PFN_vkGetDeviceProcAddr gdpa;
    PFN_vkSetDeviceLoaderData setData; // registra no loader os objetos que a camada cria (comandos)
    F(DestroyDevice); F(GetDeviceQueue); F(GetDeviceQueue2); F(CreateSwapchainKHR); F(DestroySwapchainKHR); F(GetSwapchainImagesKHR); F(QueuePresentKHR);
    F(CreateRenderPass); F(DestroyRenderPass); F(CreateImageView); F(DestroyImageView); F(CreateFramebuffer); F(DestroyFramebuffer);
    F(CreateShaderModule); F(DestroyShaderModule); F(CreatePipelineLayout); F(DestroyPipelineLayout); F(CreateGraphicsPipelines); F(DestroyPipeline);
    F(CreateDescriptorSetLayout); F(DestroyDescriptorSetLayout); F(CreateDescriptorPool); F(DestroyDescriptorPool); F(AllocateDescriptorSets); F(UpdateDescriptorSets);
    F(CreateSampler); F(DestroySampler); F(CreateImage); F(DestroyImage); F(GetImageMemoryRequirements); F(BindImageMemory);
    F(CreateBuffer); F(DestroyBuffer); F(GetBufferMemoryRequirements); F(BindBufferMemory); F(AllocateMemory); F(FreeMemory); F(MapMemory); F(UnmapMemory);
    F(CreateCommandPool); F(DestroyCommandPool); F(AllocateCommandBuffers); F(BeginCommandBuffer); F(EndCommandBuffer); F(ResetCommandBuffer);
    F(CmdBeginRenderPass); F(CmdEndRenderPass); F(CmdBindPipeline); F(CmdBindDescriptorSets); F(CmdBindVertexBuffers); F(CmdDraw);
    F(CmdSetViewport); F(CmdSetScissor); F(CmdPipelineBarrier); F(CmdCopyBufferToImage); F(CmdCopyImageToBuffer);
    F(QueueSubmit); F(CreateFence); F(DestroyFence); F(WaitForFences); F(ResetFences); F(CreateSemaphore); F(DestroySemaphore); F(DeviceWaitIdle);
    VkPhysicalDeviceMemoryProperties mem;
    uint32_t nFam; VkQueueFamilyProperties fam[16];
    struct { VkQueue q; uint32_t fam; } filas[32]; int nFilas;
    // recursos do desenho (criados no primeiro quadro)
    int pronto, falhou;
    VkImage fonte; VkDeviceMemory fonteMem; VkImageView fonteView; VkSampler amostra;
    VkDescriptorSetLayout dsl; VkDescriptorPool dpool; VkDescriptorSet ds; VkPipelineLayout pl; VkShaderModule vs, fs;
} Disp;
#undef F
static Disp g_disp[8];

static Disp *dispDe(void *chave) { for (int i = 0; i < 8; i++) if (g_disp[i].chave == chave) return &g_disp[i]; return NULL; }

// ---------------------------------------------------------------- trocas de quadros (swapchains)
#define MAX_IMG 8
typedef struct {
    VkSwapchainKHR sc; Disp *d; VkFormat fmt; VkExtent2D ext; uint32_t n; int foto;
    VkImage img[MAX_IMG]; VkImageView view[MAX_IMG]; VkFramebuffer fb[MAX_IMG];
    VkCommandPool pool; VkCommandBuffer cb[MAX_IMG]; VkFence cerca[MAX_IMG]; VkSemaphore sem[MAX_IMG];
    VkBuffer vb[MAX_IMG]; VkDeviceMemory vbMem[MAX_IMG]; void *vbMap[MAX_IMG];
    VkRenderPass rp; VkPipeline pipe; uint32_t fam; int pronto, falhou;
} Troca;
static Troca g_trocas[16];

static Troca *trocaDe(VkSwapchainKHR sc) { for (int i = 0; i < 16; i++) if (g_trocas[i].sc == sc && sc) return &g_trocas[i]; return NULL; }

static int tipoMemoria(Disp *d, uint32_t bits, VkMemoryPropertyFlags quer) {
    for (uint32_t i = 0; i < d->mem.memoryTypeCount; i++)
        if ((bits & (1u << i)) && (d->mem.memoryTypes[i].propertyFlags & quer) == quer) return (int)i;
    return -1;
}

static void marca(Disp *d, VkCommandBuffer cb) { if (d->setData) d->setData(d->dev, cb); else *(void **)cb = *(void **)d->dev; }

static int criaBuffer(Disp *d, VkDeviceSize tam, VkBufferUsageFlags uso, VkBuffer *b, VkDeviceMemory *m, void **mapa) {
    VkBufferCreateInfo bi = { VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO }; bi.size = tam; bi.usage = uso; bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    if (d->CreateBuffer(d->dev, &bi, NULL, b) != VK_SUCCESS) return 0;
    VkMemoryRequirements r; d->GetBufferMemoryRequirements(d->dev, *b, &r);
    int t = tipoMemoria(d, r.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    VkMemoryAllocateInfo ai = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO }; ai.allocationSize = r.size; ai.memoryTypeIndex = (uint32_t)t;
    if (t < 0 || d->AllocateMemory(d->dev, &ai, NULL, m) != VK_SUCCESS) return 0;
    d->BindBufferMemory(d->dev, *b, *m, 0);
    return d->MapMemory(d->dev, *m, 0, VK_WHOLE_SIZE, 0, mapa) == VK_SUCCESS;
}

static void barreira(Disp *d, VkCommandBuffer cb, VkImage img, VkImageLayout de, VkImageLayout para, VkAccessFlags ade, VkAccessFlags apara, VkPipelineStageFlags sde, VkPipelineStageFlags spara) {
    VkImageMemoryBarrier b = { VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER };
    b.oldLayout = de; b.newLayout = para; b.srcAccessMask = ade; b.dstAccessMask = apara;
    b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED; b.image = img;
    b.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; b.subresourceRange.levelCount = 1; b.subresourceRange.layerCount = 1;
    d->CmdPipelineBarrier(cb, sde, spara, 0, 0, NULL, 0, NULL, 1, &b);
}

// textura das letras, descritores e shaders (uma vez por dispositivo; usa a fila do primeiro Present)
static int preparaDisp(Disp *d, VkQueue q, uint32_t fam) {
    BYTE *atlas = pegaAtlas();
    if (!atlas) return 0;
    VkCommandPool pool;
    VkCommandPoolCreateInfo pci = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO }; pci.queueFamilyIndex = fam;
    if (d->CreateCommandPool(d->dev, &pci, NULL, &pool) != VK_SUCCESS) return 0;
    VkImageCreateInfo ii = { VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO };
    ii.imageType = VK_IMAGE_TYPE_2D; ii.format = VK_FORMAT_R8G8B8A8_UNORM; ii.extent.width = ATLAS_W; ii.extent.height = ATLAS_H; ii.extent.depth = 1;
    ii.mipLevels = 1; ii.arrayLayers = 1; ii.samples = VK_SAMPLE_COUNT_1_BIT; ii.tiling = VK_IMAGE_TILING_OPTIMAL;
    ii.usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT; ii.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    if (d->CreateImage(d->dev, &ii, NULL, &d->fonte) != VK_SUCCESS) return 0;
    VkMemoryRequirements r; d->GetImageMemoryRequirements(d->dev, d->fonte, &r);
    int t = tipoMemoria(d, r.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    if (t < 0) t = tipoMemoria(d, r.memoryTypeBits, 0);
    VkMemoryAllocateInfo ai = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO }; ai.allocationSize = r.size; ai.memoryTypeIndex = (uint32_t)t;
    if (d->AllocateMemory(d->dev, &ai, NULL, &d->fonteMem) != VK_SUCCESS) return 0;
    d->BindImageMemory(d->dev, d->fonte, d->fonteMem, 0);
    // envio das letras pela fila do jogo, esperando terminar
    VkBuffer st; VkDeviceMemory stMem; void *mapa;
    if (!criaBuffer(d, ATLAS_W * ATLAS_H * 4, VK_BUFFER_USAGE_TRANSFER_SRC_BIT, &st, &stMem, &mapa)) return 0;
    memcpy(mapa, atlas, ATLAS_W * ATLAS_H * 4);
    VkCommandBufferAllocateInfo ca = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO }; ca.commandPool = pool; ca.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY; ca.commandBufferCount = 1;
    VkCommandBuffer cb; d->AllocateCommandBuffers(d->dev, &ca, &cb);
    marca(d, cb);
    VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO }; bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    d->BeginCommandBuffer(cb, &bi);
    barreira(d, cb, d->fonte, VK_IMAGE_LAYOUT_UNDEFINED, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 0, VK_ACCESS_TRANSFER_WRITE_BIT, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT);
    VkBufferImageCopy cp; memset(&cp, 0, sizeof cp);
    cp.imageSubresource.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; cp.imageSubresource.layerCount = 1; cp.imageExtent.width = ATLAS_W; cp.imageExtent.height = ATLAS_H; cp.imageExtent.depth = 1;
    d->CmdCopyBufferToImage(cb, st, d->fonte, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &cp);
    barreira(d, cb, d->fonte, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL, VK_ACCESS_TRANSFER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT);
    d->EndCommandBuffer(cb);
    VkFenceCreateInfo fi = { VK_STRUCTURE_TYPE_FENCE_CREATE_INFO }; VkFence f; d->CreateFence(d->dev, &fi, NULL, &f);
    VkSubmitInfo si = { VK_STRUCTURE_TYPE_SUBMIT_INFO }; si.commandBufferCount = 1; si.pCommandBuffers = &cb;
    int ok = d->QueueSubmit(q, 1, &si, f) == VK_SUCCESS && d->WaitForFences(d->dev, 1, &f, VK_TRUE, 5000000000ull) == VK_SUCCESS;
    d->DestroyFence(d->dev, f, NULL);
    d->DestroyCommandPool(d->dev, pool, NULL);
    d->UnmapMemory(d->dev, stMem); d->DestroyBuffer(d->dev, st, NULL); d->FreeMemory(d->dev, stMem, NULL);
    if (!ok) return 0;
    VkImageViewCreateInfo vi = { VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO };
    vi.image = d->fonte; vi.viewType = VK_IMAGE_VIEW_TYPE_2D; vi.format = VK_FORMAT_R8G8B8A8_UNORM;
    vi.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; vi.subresourceRange.levelCount = 1; vi.subresourceRange.layerCount = 1;
    if (d->CreateImageView(d->dev, &vi, NULL, &d->fonteView) != VK_SUCCESS) return 0;
    VkSamplerCreateInfo sm = { VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO };
    sm.magFilter = sm.minFilter = VK_FILTER_LINEAR; sm.addressModeU = sm.addressModeV = sm.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE; sm.maxLod = 1;
    if (d->CreateSampler(d->dev, &sm, NULL, &d->amostra) != VK_SUCCESS) return 0;
    VkDescriptorSetLayoutBinding lb = { 0, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 1, VK_SHADER_STAGE_FRAGMENT_BIT, NULL };
    VkDescriptorSetLayoutCreateInfo li = { VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO }; li.bindingCount = 1; li.pBindings = &lb;
    if (d->CreateDescriptorSetLayout(d->dev, &li, NULL, &d->dsl) != VK_SUCCESS) return 0;
    VkDescriptorPoolSize ps = { VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 1 };
    VkDescriptorPoolCreateInfo pi = { VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO }; pi.maxSets = 1; pi.poolSizeCount = 1; pi.pPoolSizes = &ps;
    if (d->CreateDescriptorPool(d->dev, &pi, NULL, &d->dpool) != VK_SUCCESS) return 0;
    VkDescriptorSetAllocateInfo da = { VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO }; da.descriptorPool = d->dpool; da.descriptorSetCount = 1; da.pSetLayouts = &d->dsl;
    if (d->AllocateDescriptorSets(d->dev, &da, &d->ds) != VK_SUCCESS) return 0;
    VkDescriptorImageInfo dii = { d->amostra, d->fonteView, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL };
    VkWriteDescriptorSet w = { VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET }; w.dstSet = d->ds; w.descriptorCount = 1; w.descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER; w.pImageInfo = &dii;
    d->UpdateDescriptorSets(d->dev, 1, &w, 0, NULL);
    VkPipelineLayoutCreateInfo pli = { VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO }; pli.setLayoutCount = 1; pli.pSetLayouts = &d->dsl;
    if (d->CreatePipelineLayout(d->dev, &pli, NULL, &d->pl) != VK_SUCCESS) return 0;
    VkShaderModuleCreateInfo mi = { VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO };
    mi.codeSize = sizeof niwvk_vs; mi.pCode = niwvk_vs;
    if (d->CreateShaderModule(d->dev, &mi, NULL, &d->vs) != VK_SUCCESS) return 0;
    mi.codeSize = sizeof niwvk_fs; mi.pCode = niwvk_fs;
    return d->CreateShaderModule(d->dev, &mi, NULL, &d->fs) == VK_SUCCESS;
}

static void soltaTroca(Troca *t) {
    Disp *d = t->d;
    if (!d) return;
    if (t->pronto) {
        d->WaitForFences(d->dev, t->n, t->cerca, VK_TRUE, 2000000000ull);
        for (uint32_t i = 0; i < t->n; i++) {
            d->DestroyFramebuffer(d->dev, t->fb[i], NULL); d->DestroyImageView(d->dev, t->view[i], NULL);
            d->DestroyFence(d->dev, t->cerca[i], NULL); d->DestroySemaphore(d->dev, t->sem[i], NULL);
            if (t->vbMem[i]) { d->UnmapMemory(d->dev, t->vbMem[i]); d->DestroyBuffer(d->dev, t->vb[i], NULL); d->FreeMemory(d->dev, t->vbMem[i], NULL); }
        }
        d->DestroyCommandPool(d->dev, t->pool, NULL);
        d->DestroyPipeline(d->dev, t->pipe, NULL); d->DestroyRenderPass(d->dev, t->rp, NULL);
    }
    memset(t, 0, sizeof *t);
}

// render pass, pipeline, quadros e comandos de uma troca de quadros (na família da fila que apresenta)
static int preparaTroca(Troca *t, uint32_t fam) {
    Disp *d = t->d;
    t->fam = fam;
    VkCommandPoolCreateInfo ci = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO }; ci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT; ci.queueFamilyIndex = fam;
    if (d->CreateCommandPool(d->dev, &ci, NULL, &t->pool) != VK_SUCCESS) return 0;
    t->pronto = 1; // a partir daqui soltaTroca limpa o que foi criado
    VkAttachmentDescription at; memset(&at, 0, sizeof at);
    at.format = t->fmt; at.samples = VK_SAMPLE_COUNT_1_BIT; at.loadOp = VK_ATTACHMENT_LOAD_OP_LOAD; at.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
    at.stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE; at.stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
    at.initialLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR; at.finalLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR;
    VkAttachmentReference ref = { 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL };
    VkSubpassDescription sp; memset(&sp, 0, sizeof sp); sp.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS; sp.colorAttachmentCount = 1; sp.pColorAttachments = &ref;
    VkSubpassDependency dep; memset(&dep, 0, sizeof dep);
    dep.srcSubpass = VK_SUBPASS_EXTERNAL; dep.dstSubpass = 0;
    dep.srcStageMask = dep.dstStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    dep.srcAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT; dep.dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_READ_BIT | VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
    VkRenderPassCreateInfo ri = { VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO }; ri.attachmentCount = 1; ri.pAttachments = &at; ri.subpassCount = 1; ri.pSubpasses = &sp; ri.dependencyCount = 1; ri.pDependencies = &dep;
    if (d->CreateRenderPass(d->dev, &ri, NULL, &t->rp) != VK_SUCCESS) return 0;
    // pipeline
    VkPipelineShaderStageCreateInfo est[2]; memset(est, 0, sizeof est);
    est[0].sType = est[1].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    est[0].stage = VK_SHADER_STAGE_VERTEX_BIT; est[0].module = d->vs; est[0].pName = "main";
    est[1].stage = VK_SHADER_STAGE_FRAGMENT_BIT; est[1].module = d->fs; est[1].pName = "main";
    VkVertexInputBindingDescription vb = { 0, sizeof(Vertice), VK_VERTEX_INPUT_RATE_VERTEX };
    VkVertexInputAttributeDescription va[3] = { { 0, 0, VK_FORMAT_R32G32_SFLOAT, 0 }, { 1, 0, VK_FORMAT_R32G32_SFLOAT, 8 }, { 2, 0, VK_FORMAT_R32G32B32A32_SFLOAT, 16 } };
    VkPipelineVertexInputStateCreateInfo vi = { VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO };
    vi.vertexBindingDescriptionCount = 1; vi.pVertexBindingDescriptions = &vb; vi.vertexAttributeDescriptionCount = 3; vi.pVertexAttributeDescriptions = va;
    VkPipelineInputAssemblyStateCreateInfo ia = { VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO }; ia.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
    VkPipelineViewportStateCreateInfo vp = { VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO }; vp.viewportCount = 1; vp.scissorCount = 1;
    VkPipelineRasterizationStateCreateInfo rs = { VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO }; rs.polygonMode = VK_POLYGON_MODE_FILL; rs.cullMode = VK_CULL_MODE_NONE; rs.lineWidth = 1;
    VkPipelineMultisampleStateCreateInfo ms = { VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO }; ms.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;
    VkPipelineColorBlendAttachmentState ba; memset(&ba, 0, sizeof ba);
    ba.blendEnable = VK_TRUE; ba.srcColorBlendFactor = VK_BLEND_FACTOR_SRC_ALPHA; ba.dstColorBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA; ba.colorBlendOp = VK_BLEND_OP_ADD;
    ba.srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE; ba.dstAlphaBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA; ba.alphaBlendOp = VK_BLEND_OP_ADD;
    ba.colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT | VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
    VkPipelineColorBlendStateCreateInfo cb = { VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO }; cb.attachmentCount = 1; cb.pAttachments = &ba;
    VkDynamicState din[2] = { VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR };
    VkPipelineDynamicStateCreateInfo ds = { VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO }; ds.dynamicStateCount = 2; ds.pDynamicStates = din;
    VkGraphicsPipelineCreateInfo gp = { VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO };
    gp.stageCount = 2; gp.pStages = est; gp.pVertexInputState = &vi; gp.pInputAssemblyState = &ia; gp.pViewportState = &vp; gp.pRasterizationState = &rs;
    gp.pMultisampleState = &ms; gp.pColorBlendState = &cb; gp.pDynamicState = &ds; gp.layout = d->pl; gp.renderPass = t->rp;
    if (d->CreateGraphicsPipelines(d->dev, VK_NULL_HANDLE, 1, &gp, NULL, &t->pipe) != VK_SUCCESS) return 0;
    // por imagem: vista, quadro, comandos, cerca, semáforo e vértices
    VkCommandBufferAllocateInfo ca = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO }; ca.commandPool = t->pool; ca.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY; ca.commandBufferCount = t->n;
    if (d->AllocateCommandBuffers(d->dev, &ca, t->cb) != VK_SUCCESS) return 0;
    for (uint32_t i = 0; i < t->n; i++) {
        marca(d, t->cb[i]);
        VkImageViewCreateInfo iv = { VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO };
        iv.image = t->img[i]; iv.viewType = VK_IMAGE_VIEW_TYPE_2D; iv.format = t->fmt;
        iv.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; iv.subresourceRange.levelCount = 1; iv.subresourceRange.layerCount = 1;
        if (d->CreateImageView(d->dev, &iv, NULL, &t->view[i]) != VK_SUCCESS) return 0;
        VkFramebufferCreateInfo fi = { VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO };
        fi.renderPass = t->rp; fi.attachmentCount = 1; fi.pAttachments = &t->view[i]; fi.width = t->ext.width; fi.height = t->ext.height; fi.layers = 1;
        if (d->CreateFramebuffer(d->dev, &fi, NULL, &t->fb[i]) != VK_SUCCESS) return 0;
        VkFenceCreateInfo fe = { VK_STRUCTURE_TYPE_FENCE_CREATE_INFO }; fe.flags = VK_FENCE_CREATE_SIGNALED_BIT;
        VkSemaphoreCreateInfo se = { VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO };
        if (d->CreateFence(d->dev, &fe, NULL, &t->cerca[i]) != VK_SUCCESS || d->CreateSemaphore(d->dev, &se, NULL, &t->sem[i]) != VK_SUCCESS) return 0;
        if (!criaBuffer(d, sizeof(Vertice) * MAX_VERT, VK_BUFFER_USAGE_VERTEX_BUFFER_BIT, &t->vb[i], &t->vbMem[i], &t->vbMap[i])) return 0;
    }
    return 1;
}

// teste: copia o quadro (já com o contador) e salva em .bmp
static void fotoVk(Troca *t, VkQueue q, uint32_t idx) {
    Disp *d = t->d;
    int bgra = t->fmt == VK_FORMAT_B8G8R8A8_UNORM || t->fmt == VK_FORMAT_B8G8R8A8_SRGB;
    int rgba = t->fmt == VK_FORMAT_R8G8B8A8_UNORM || t->fmt == VK_FORMAT_R8G8B8A8_SRGB;
    if (!bgra && !rgba) { logf_("overlay: foto não feita (formato %d)", t->fmt); return; }
    VkBuffer b; VkDeviceMemory m; void *mapa;
    VkDeviceSize tam = (VkDeviceSize)t->ext.width * t->ext.height * 4;
    if (!criaBuffer(d, tam, VK_BUFFER_USAGE_TRANSFER_DST_BIT, &b, &m, &mapa)) return;
    VkCommandBufferAllocateInfo ca = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO }; ca.commandPool = t->pool; ca.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY; ca.commandBufferCount = 1;
    VkCommandBuffer cb; d->AllocateCommandBuffers(d->dev, &ca, &cb);
    marca(d, cb);
    VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO }; bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    d->BeginCommandBuffer(cb, &bi);
    barreira(d, cb, t->img[idx], VK_IMAGE_LAYOUT_PRESENT_SRC_KHR, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT, VK_ACCESS_TRANSFER_READ_BIT, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT);
    VkBufferImageCopy cp; memset(&cp, 0, sizeof cp);
    cp.imageSubresource.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; cp.imageSubresource.layerCount = 1; cp.imageExtent.width = t->ext.width; cp.imageExtent.height = t->ext.height; cp.imageExtent.depth = 1;
    d->CmdCopyImageToBuffer(cb, t->img[idx], VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, b, 1, &cp);
    barreira(d, cb, t->img[idx], VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, VK_IMAGE_LAYOUT_PRESENT_SRC_KHR, VK_ACCESS_TRANSFER_READ_BIT, 0, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT);
    d->EndCommandBuffer(cb);
    VkFenceCreateInfo fi = { VK_STRUCTURE_TYPE_FENCE_CREATE_INFO }; VkFence f; d->CreateFence(d->dev, &fi, NULL, &f);
    VkSubmitInfo si = { VK_STRUCTURE_TYPE_SUBMIT_INFO }; si.commandBufferCount = 1; si.pCommandBuffers = &cb;
    if (d->QueueSubmit(q, 1, &si, f) == VK_SUCCESS && d->WaitForFences(d->dev, 1, &f, VK_TRUE, 5000000000ull) == VK_SUCCESS)
        gravaBmp((const BYTE *)mapa, t->ext.width, t->ext.height, t->ext.width * 4, 0, rgba);
    d->DestroyFence(d->dev, f, NULL);
    d->UnmapMemory(d->dev, m); d->DestroyBuffer(d->dev, b, NULL); d->FreeMemory(d->dev, m, NULL);
}

// grava os comandos que desenham o contador na imagem idx e manda para a fila; devolve o semáforo de "pronto"
static VkSemaphore desenhaVk(Troca *t, VkQueue q, uint32_t idx, uint32_t nEspera, const VkSemaphore *espera) {
    Disp *d = t->d;
    if (idx >= t->n) return VK_NULL_HANDLE;
    d->WaitForFences(d->dev, 1, &t->cerca[idx], VK_TRUE, 1000000000ull);
    d->ResetFences(d->dev, 1, &t->cerca[idx]);
    montaOverlay((float)t->ext.width, (float)t->ext.height);
    memcpy(t->vbMap[idx], g_v, sizeof(Vertice) * g_nv);
    VkCommandBuffer cb = t->cb[idx];
    d->ResetCommandBuffer(cb, 0);
    VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO }; bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    d->BeginCommandBuffer(cb, &bi);
    VkRenderPassBeginInfo rb = { VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO };
    rb.renderPass = t->rp; rb.framebuffer = t->fb[idx]; rb.renderArea.extent = t->ext;
    d->CmdBeginRenderPass(cb, &rb, VK_SUBPASS_CONTENTS_INLINE);
    d->CmdBindPipeline(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, t->pipe);
    VkViewport vp = { 0, 0, (float)t->ext.width, (float)t->ext.height, 0, 1 };
    VkRect2D sc = { { 0, 0 }, t->ext };
    d->CmdSetViewport(cb, 0, 1, &vp); d->CmdSetScissor(cb, 0, 1, &sc);
    d->CmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, d->pl, 0, 1, &d->ds, 0, NULL);
    VkDeviceSize desl = 0;
    d->CmdBindVertexBuffers(cb, 0, 1, &t->vb[idx], &desl);
    d->CmdDraw(cb, (uint32_t)g_nv, 1, 0, 0);
    d->CmdEndRenderPass(cb);
    d->EndCommandBuffer(cb);
    VkPipelineStageFlags estagios[16];
    for (uint32_t i = 0; i < nEspera && i < 16; i++) estagios[i] = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    VkSubmitInfo si = { VK_STRUCTURE_TYPE_SUBMIT_INFO };
    si.waitSemaphoreCount = nEspera < 16 ? nEspera : 16; si.pWaitSemaphores = espera; si.pWaitDstStageMask = estagios;
    si.commandBufferCount = 1; si.pCommandBuffers = &cb; si.signalSemaphoreCount = 1; si.pSignalSemaphores = &t->sem[idx];
    if (d->QueueSubmit(q, 1, &si, t->cerca[idx]) != VK_SUCCESS) return VK_NULL_HANDLE;
    if (t->foto && !g_fotoFeita && g_quadrosTotal > 60 && g_fps > 0) {
        g_fotoFeita = 1;
        d->WaitForFences(d->dev, 1, &t->cerca[idx], VK_TRUE, 5000000000ull);
        fotoVk(t, q, idx);
    }
    return t->sem[idx];
}

// ---------------------------------------------------------------- funções da camada
static VKAPI_ATTR VkResult VKAPI_CALL n_QueuePresentKHR(VkQueue q, const VkPresentInfoKHR *pi) {
    Disp *d = dispDe(CHAVE(q));
    if (!d) return VK_ERROR_DEVICE_LOST;
    contaQuadro(); atalhoQuadro();
    if (!overlayVisivel() || d->falhou) return d->QueuePresentKHR(q, pi);
    EnterCriticalSection(&g_cs);
    VkSemaphore prontos[16]; uint32_t np = 0;
    uint32_t fam = UINT32_MAX;
    for (int i = 0; i < d->nFilas; i++) if (d->filas[i].q == q) fam = d->filas[i].fam;
    // só desenha se a fila que apresenta faz gráficos (quase sempre)
    if (fam < d->nFam && (d->fam[fam].queueFlags & VK_QUEUE_GRAPHICS_BIT)) {
        for (uint32_t i = 0; i < pi->swapchainCount && np < 16; i++) {
            Troca *t = trocaDe(pi->pSwapchains[i]);
            if (!t || t->falhou) continue;
            if (!d->pronto) {
                d->pronto = preparaDisp(d, q, fam);
                if (!d->pronto) { d->falhou = 1; logf_("overlay: não consegui preparar as letras no Vulkan"); break; }
                logf_("overlay: desenhando no Vulkan");
            }
            if (!t->pronto && !preparaTroca(t, fam)) { soltaTroca(t); logf_("overlay: não consegui preparar o desenho no Vulkan"); continue; }
            if (t->fam != fam) continue; // apresentada por outra família de filas: os comandos não servem
            VkSemaphore s = desenhaVk(t, q, pi->pImageIndices[i], np ? 0 : pi->waitSemaphoreCount, np ? NULL : pi->pWaitSemaphores);
            if (s) { prontos[np++] = s; g_ultimoDesenho = GetTickCount(); }
        }
    }
    LeaveCriticalSection(&g_cs);
    if (!np) return d->QueuePresentKHR(q, pi);
    VkPresentInfoKHR p2 = *pi;
    p2.waitSemaphoreCount = np; p2.pWaitSemaphores = prontos;
    return d->QueuePresentKHR(q, &p2);
}

static VKAPI_ATTR VkResult VKAPI_CALL n_CreateSwapchainKHR(VkDevice dev, const VkSwapchainCreateInfoKHR *ci, const VkAllocationCallbacks *al, VkSwapchainKHR *sc) {
    Disp *d = dispDe(CHAVE(dev));
    VkSwapchainCreateInfoKHR c = *ci;
    int foto = g_foto[0] != 0;
    c.imageUsage |= VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | (foto ? VK_IMAGE_USAGE_TRANSFER_SRC_BIT : 0);
    VkResult r = d->CreateSwapchainKHR(dev, &c, al, sc);
    int extra = r == VK_SUCCESS;
    if (!extra) r = d->CreateSwapchainKHR(dev, ci, al, sc); // o pedido original, se o extra não for aceito
    if (r != VK_SUCCESS) return r;
    if (!extra) foto = 0;
    EnterCriticalSection(&g_cs);
    // a troca antiga (oldSwapchain) vira inválida para desenho
    if (ci->oldSwapchain) { Troca *v = trocaDe(ci->oldSwapchain); if (v) soltaTroca(v); }
    for (int i = 0; i < 16; i++) if (!g_trocas[i].sc) {
        Troca *t = &g_trocas[i];
        t->sc = *sc; t->d = d; t->fmt = ci->imageFormat; t->ext = ci->imageExtent; t->foto = foto;
        uint32_t n = 0; d->GetSwapchainImagesKHR(dev, *sc, &n, NULL);
        if (n > MAX_IMG) { t->falhou = 1; break; }
        t->n = n; d->GetSwapchainImagesKHR(dev, *sc, &t->n, t->img);
        if (!extra && !(ci->imageUsage & VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT)) t->falhou = 1;
        break;
    }
    LeaveCriticalSection(&g_cs);
    return VK_SUCCESS;
}

static VKAPI_ATTR void VKAPI_CALL n_DestroySwapchainKHR(VkDevice dev, VkSwapchainKHR sc, const VkAllocationCallbacks *al) {
    Disp *d = dispDe(CHAVE(dev));
    EnterCriticalSection(&g_cs);
    Troca *t = trocaDe(sc);
    if (t) soltaTroca(t);
    LeaveCriticalSection(&g_cs);
    d->DestroySwapchainKHR(dev, sc, al);
}

static void anotaFila(Disp *d, VkQueue q, uint32_t fam) {
    for (int i = 0; i < d->nFilas; i++) if (d->filas[i].q == q) return;
    if (d->nFilas < 32) { d->filas[d->nFilas].q = q; d->filas[d->nFilas].fam = fam; d->nFilas++; }
}

static VKAPI_ATTR void VKAPI_CALL n_GetDeviceQueue(VkDevice dev, uint32_t fam, uint32_t idx, VkQueue *q) {
    Disp *d = dispDe(CHAVE(dev));
    d->GetDeviceQueue(dev, fam, idx, q);
    if (*q) anotaFila(d, *q, fam);
}

static VKAPI_ATTR void VKAPI_CALL n_GetDeviceQueue2(VkDevice dev, const VkDeviceQueueInfo2 *qi, VkQueue *q) {
    Disp *d = dispDe(CHAVE(dev));
    d->GetDeviceQueue2(dev, qi, q);
    if (*q) anotaFila(d, *q, qi->queueFamilyIndex);
}

static VKAPI_ATTR void VKAPI_CALL n_DestroyDevice(VkDevice dev, const VkAllocationCallbacks *al) {
    Disp *d = dispDe(CHAVE(dev));
    if (!d) return;
    EnterCriticalSection(&g_cs);
    d->DeviceWaitIdle(dev);
    for (int i = 0; i < 16; i++) if (g_trocas[i].d == d) soltaTroca(&g_trocas[i]);
    if (d->pronto || d->fonte) {
        d->DestroyShaderModule(dev, d->vs, NULL); d->DestroyShaderModule(dev, d->fs, NULL);
        d->DestroyPipelineLayout(dev, d->pl, NULL); d->DestroyDescriptorPool(dev, d->dpool, NULL); d->DestroyDescriptorSetLayout(dev, d->dsl, NULL);
        d->DestroySampler(dev, d->amostra, NULL); d->DestroyImageView(dev, d->fonteView, NULL); d->DestroyImage(dev, d->fonte, NULL); d->FreeMemory(dev, d->fonteMem, NULL);
    }
    PFN_vkDestroyDevice destroi = d->DestroyDevice;
    memset(d, 0, sizeof *d);
    LeaveCriticalSection(&g_cs);
    destroi(dev, al);
}

static VKAPI_ATTR VkResult VKAPI_CALL n_CreateDevice(VkPhysicalDevice fis, const VkDeviceCreateInfo *ci, const VkAllocationCallbacks *al, VkDevice *dev) {
    VkLayerDeviceCreateInfo *li = (VkLayerDeviceCreateInfo *)ci->pNext;
    while (li && !(li->sType == VK_STRUCTURE_TYPE_LOADER_DEVICE_CREATE_INFO && li->function == VK_LAYER_LINK_INFO)) li = (VkLayerDeviceCreateInfo *)li->pNext;
    if (!li) return VK_ERROR_INITIALIZATION_FAILED;
    PFN_vkGetInstanceProcAddr gipa = li->u.pLayerInfo->pfnNextGetInstanceProcAddr;
    PFN_vkGetDeviceProcAddr gdpa = li->u.pLayerInfo->pfnNextGetDeviceProcAddr;
    VkLayerDeviceCreateInfo *cbk = (VkLayerDeviceCreateInfo *)ci->pNext;
    while (cbk && !(cbk->sType == VK_STRUCTURE_TYPE_LOADER_DEVICE_CREATE_INFO && cbk->function == VK_LOADER_DATA_CALLBACK)) cbk = (VkLayerDeviceCreateInfo *)cbk->pNext;
    li->u.pLayerInfo = li->u.pLayerInfo->pNext;
    Inst *in = instDe(CHAVE(fis));
    PFN_vkCreateDevice cria = (PFN_vkCreateDevice)gipa(in ? in->inst : VK_NULL_HANDLE, "vkCreateDevice");
    if (!cria) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult r = cria(fis, ci, al, dev);
    if (r != VK_SUCCESS) return r;
    EnterCriticalSection(&g_cs);
    Disp *d = NULL;
    for (int i = 0; i < 8; i++) if (!g_disp[i].chave) { d = &g_disp[i]; break; }
    if (d) {
        memset(d, 0, sizeof *d);
        d->chave = CHAVE(*dev); d->dev = *dev; d->fis = fis; d->inst = in; d->gdpa = gdpa;
        d->setData = cbk ? cbk->u.pfnSetDeviceLoaderData : NULL;
#define P(n) d->n = (PFN_vk##n)gdpa(*dev, "vk" #n)
        P(DestroyDevice); P(GetDeviceQueue); P(GetDeviceQueue2); P(CreateSwapchainKHR); P(DestroySwapchainKHR); P(GetSwapchainImagesKHR); P(QueuePresentKHR);
        P(CreateRenderPass); P(DestroyRenderPass); P(CreateImageView); P(DestroyImageView); P(CreateFramebuffer); P(DestroyFramebuffer);
        P(CreateShaderModule); P(DestroyShaderModule); P(CreatePipelineLayout); P(DestroyPipelineLayout); P(CreateGraphicsPipelines); P(DestroyPipeline);
        P(CreateDescriptorSetLayout); P(DestroyDescriptorSetLayout); P(CreateDescriptorPool); P(DestroyDescriptorPool); P(AllocateDescriptorSets); P(UpdateDescriptorSets);
        P(CreateSampler); P(DestroySampler); P(CreateImage); P(DestroyImage); P(GetImageMemoryRequirements); P(BindImageMemory);
        P(CreateBuffer); P(DestroyBuffer); P(GetBufferMemoryRequirements); P(BindBufferMemory); P(AllocateMemory); P(FreeMemory); P(MapMemory); P(UnmapMemory);
        P(CreateCommandPool); P(DestroyCommandPool); P(AllocateCommandBuffers); P(BeginCommandBuffer); P(EndCommandBuffer); P(ResetCommandBuffer);
        P(CmdBeginRenderPass); P(CmdEndRenderPass); P(CmdBindPipeline); P(CmdBindDescriptorSets); P(CmdBindVertexBuffers); P(CmdDraw);
        P(CmdSetViewport); P(CmdSetScissor); P(CmdPipelineBarrier); P(CmdCopyBufferToImage); P(CmdCopyImageToBuffer);
        P(QueueSubmit); P(CreateFence); P(DestroyFence); P(WaitForFences); P(ResetFences); P(CreateSemaphore); P(DestroySemaphore); P(DeviceWaitIdle);
#undef P
        if (in) {
            in->GetPhysicalDeviceMemoryProperties(fis, &d->mem);
            d->nFam = 16; in->GetPhysicalDeviceQueueFamilyProperties(fis, &d->nFam, d->fam);
        }
        // sem a função de troca de quadros (jogo sem janela) não há o que desenhar
        if (!d->QueuePresentKHR || !d->CreateSwapchainKHR || !in) d->falhou = 1;
    }
    LeaveCriticalSection(&g_cs);
    return VK_SUCCESS;
}

static VKAPI_ATTR void VKAPI_CALL n_DestroyInstance(VkInstance inst, const VkAllocationCallbacks *al) {
    Inst *in = instDe(CHAVE(inst));
    if (!in) return;
    PFN_vkDestroyInstance destroi = in->DestroyInstance;
    EnterCriticalSection(&g_cs); memset(in, 0, sizeof *in); LeaveCriticalSection(&g_cs);
    destroi(inst, al);
}

// Ligada ou só de passagem? Aberto pelo launcher (NIWINPUT_FPS no ambiente): ligada. Registrada no Windows
// (jogos da Steam): só se o jogo estiver na lista jogos.txt que o launcher escreve ao lado da pasta da DLL
// ("fps=1", "pos=N", "log=<pasta>", "jogo=<id>|<pasta do jogo>"). Fora da lista a camada só repassa tudo.
static volatile LONG g_ativo = -1;


static void decideAtivo(void) {
    if (g_ativo >= 0) return;
    // overlay desligado para este jogo (o launcher abriu com NIWINPUT_OVERLAY=0): a camada só repassa as chamadas
    if (envInt(L"NIWINPUT_OVERLAY", 1) == 0) { InterlockedExchange(&g_ativo, 0); return; }
    if (GetEnvironmentVariableW(L"NIWINPUT_FPS", NULL, 0)) { InterlockedExchange(&g_ativo, 1); return; } // NIWINPUT_FPS=0 também: ligada, contador escondido
    WCHAR lista[MAX_PATH], exe[MAX_PATH];
    HMODULE eu = NULL;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)decideAtivo, &eu);
    GetModuleFileNameW(eu, lista, MAX_PATH);
    for (int i = 0; i < 2; i++) { WCHAR *b = wcsrchr(lista, L'\\'); if (b) *b = 0; } // .../vulkan/x64/niwvk.dll -> .../vulkan
    wcscat_s(lista, MAX_PATH, L"\\jogos.txt");
    GetModuleFileNameW(NULL, exe, MAX_PATH);
    CharLowerW(exe);
    int ativo = 0, fps = 0, fpsJogo = -1, pos = 0; WCHAR logDir[MAX_PATH] = L"", id[32] = L"";
    FILE *f = NULL;
    if (_wfopen_s(&f, lista, L"rt, ccs=UTF-8") == 0 && f) {
        WCHAR l[1024];
        while (fgetws(l, 1024, f)) {
            size_t n = wcslen(l); while (n && (l[n - 1] == L'\n' || l[n - 1] == L'\r')) l[--n] = 0;
            if (!wcsncmp(l, L"fps=", 4)) fps = _wtoi(l + 4);
            else if (!wcsncmp(l, L"pos=", 4)) pos = _wtoi(l + 4) & 3;
            else if (!wcsncmp(l, L"log=", 4)) lstrcpynW(logDir, l + 4, MAX_PATH);
            else if (!wcsncmp(l, L"jogo=", 5) && !ativo) {
                WCHAR *barra = wcschr(l + 5, L'|');
                if (!barra) continue;
                *barra = 0;
                WCHAR *pasta = barra + 1, *minutos = NULL, *nome = NULL;
                // jogo=id|pasta|minutos|nome|fps (minutos e nome para o menu; fps = contador visível neste jogo, se houver)
                int fpsDoJogo = -1;
                WCHAR *b2 = wcschr(pasta, L'|');
                if (b2) {
                    *b2 = 0; minutos = b2 + 1; WCHAR *b3 = wcschr(minutos, L'|');
                    if (b3) { *b3 = 0; nome = b3 + 1; WCHAR *b4 = wcschr(nome, L'|'); if (b4) { *b4 = 0; fpsDoJogo = _wtoi(b4 + 1) != 0; } }
                }
                CharLowerW(pasta);
                size_t np = wcslen(pasta);
                if (np > 3 && !wcsncmp(exe, pasta, np) && (exe[np] == L'\\' || pasta[np - 1] == L'\\')) {
                    ativo = 1; fpsJogo = fpsDoJogo; lstrcpynW(id, l + 5, 32);
                    g_idJogo = _wtoi(id);
                    if (minutos) g_minutosAntes = _wtoi(minutos);
                    if (nome) WideCharToMultiByte(1252, 0, nome, -1, g_nomeJogo, sizeof g_nomeJogo, "?", NULL);
                }
            }
        }
        fclose(f);
    }
    if (ativo) {
        // ligada no jogo listado; o contador aparece conforme o campo do jogo (senão a linha fps= global)
        int visivel = fpsJogo >= 0 ? fpsJogo : fps;
        opt_fps = visivel; opt_fpsPos = pos; g_fpsVisivel = visivel;
        if (logDir[0] && id[0]) swprintf_s(g_log, MAX_PATH, L"%s\\%s.log", logDir, id);
    }
    InterlockedExchange(&g_ativo, ativo);
}

static VKAPI_ATTR VkResult VKAPI_CALL n_CreateInstance(const VkInstanceCreateInfo *ci, const VkAllocationCallbacks *al, VkInstance *inst) {
    decideAtivo();
    VkLayerInstanceCreateInfo *li = (VkLayerInstanceCreateInfo *)ci->pNext;
    while (li && !(li->sType == VK_STRUCTURE_TYPE_LOADER_INSTANCE_CREATE_INFO && li->function == VK_LAYER_LINK_INFO)) li = (VkLayerInstanceCreateInfo *)li->pNext;
    if (!li) return VK_ERROR_INITIALIZATION_FAILED;
    PFN_vkGetInstanceProcAddr gipa = li->u.pLayerInfo->pfnNextGetInstanceProcAddr;
    li->u.pLayerInfo = li->u.pLayerInfo->pNext;
    PFN_vkCreateInstance cria = (PFN_vkCreateInstance)gipa(VK_NULL_HANDLE, "vkCreateInstance");
    if (!cria) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult r = cria(ci, al, inst);
    if (r != VK_SUCCESS) return r;
    EnterCriticalSection(&g_cs);
    for (int i = 0; i < 8; i++) if (!g_inst[i].chave) {
        Inst *in = &g_inst[i];
        in->chave = CHAVE(*inst); in->inst = *inst; in->gipa = gipa;
        in->DestroyInstance = (PFN_vkDestroyInstance)gipa(*inst, "vkDestroyInstance");
        in->GetPhysicalDeviceMemoryProperties = (PFN_vkGetPhysicalDeviceMemoryProperties)gipa(*inst, "vkGetPhysicalDeviceMemoryProperties");
        in->GetPhysicalDeviceQueueFamilyProperties = (PFN_vkGetPhysicalDeviceQueueFamilyProperties)gipa(*inst, "vkGetPhysicalDeviceQueueFamilyProperties");
        break;
    }
    LeaveCriticalSection(&g_cs);
    static LONG uma;
    if (g_ativo == 1 && InterlockedExchange(&uma, 1) == 0) logf_("overlay: camada Vulkan do Niw Input ativa (FPS=%d)", (int)g_fpsVisivel);
    return VK_SUCCESS;
}

static PFN_vkVoidFunction nossa(const char *n) {
#define N(f) if (!strcmp(n, "vk" #f)) return (PFN_vkVoidFunction)n_##f
    N(CreateDevice); N(DestroyDevice); N(GetDeviceQueue); N(GetDeviceQueue2);
    N(CreateSwapchainKHR); N(DestroySwapchainKHR); N(QueuePresentKHR);
#undef N
    return NULL;
}

VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL vkGetDeviceProcAddr(VkDevice dev, const char *n) {
    if (!strcmp(n, "vkGetDeviceProcAddr")) return (PFN_vkVoidFunction)vkGetDeviceProcAddr;
    PFN_vkVoidFunction f = g_ativo == 1 ? nossa(n) : NULL;
    Disp *d0 = dev ? dispDe(CHAVE(dev)) : NULL;
    if (f && strcmp(n, "vkCreateDevice") && !(d0 && !strcmp(n, "vkGetDeviceQueue2") && !d0->GetDeviceQueue2)) return f;
    Disp *d = dev ? dispDe(CHAVE(dev)) : NULL;
    if (d && !strcmp(n, "vkGetDeviceQueue2") && !d->GetDeviceQueue2) return NULL;
    return d ? d->gdpa(dev, n) : NULL;
}

VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL vkGetInstanceProcAddr(VkInstance inst, const char *n) {
    if (!strcmp(n, "vkGetInstanceProcAddr")) return (PFN_vkVoidFunction)vkGetInstanceProcAddr;
    if (!strcmp(n, "vkGetDeviceProcAddr")) return (PFN_vkVoidFunction)vkGetDeviceProcAddr;
    if (!strcmp(n, "vkCreateInstance")) return (PFN_vkVoidFunction)n_CreateInstance;
    if (!strcmp(n, "vkDestroyInstance")) return (PFN_vkVoidFunction)n_DestroyInstance;
    PFN_vkVoidFunction f = nossa(n);
    // só de passagem: do dispositivo só o vkCreateDevice (para achar a próxima camada)
    if (f && (g_ativo == 1 || !strcmp(n, "vkCreateDevice"))) return f;
    Inst *in = inst ? instDe(CHAVE(inst)) : NULL;
    return in ? in->gipa(inst, n) : NULL;
}

VKAPI_ATTR VkResult VKAPI_CALL vkNegotiateLoaderLayerInterfaceVersion(VkNegotiateLayerInterface *v) {
    if (!v || v->sType != LAYER_NEGOTIATE_INTERFACE_STRUCT) return VK_ERROR_INITIALIZATION_FAILED;
    if (v->loaderLayerInterfaceVersion > 2) v->loaderLayerInterfaceVersion = 2;
    v->pfnGetInstanceProcAddr = vkGetInstanceProcAddr;
    v->pfnGetDeviceProcAddr = vkGetDeviceProcAddr;
    v->pfnGetPhysicalDeviceProcAddr = NULL;
    return VK_SUCCESS;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD motivo, LPVOID res) {
    (void)inst; (void)res;
    if (motivo == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(inst);
        InitializeCriticalSection(&g_cs);
        if (!GetEnvironmentVariableW(L"NIWINPUT_LOG", g_log, MAX_PATH)) g_log[0] = 0;
        opt_log = envInt(L"NIWINPUT_LOG_LIGADO", 1);
        opt_fps = envInt(L"NIWINPUT_FPS", 0);
        opt_fpsPos = envInt(L"NIWINPUT_FPS_POS", 0) & 3;
        g_fpsVisivel = opt_fps;
        if (!GetEnvironmentVariableW(L"NIWINPUT_OVERLAY_FOTO", g_foto, MAX_PATH)) g_foto[0] = 0;
        leInfoJogo();
    }
    return TRUE;
}
