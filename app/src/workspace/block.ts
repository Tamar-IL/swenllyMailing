/** The shape of a mail block. Types only, so the server can share it. */
export type BlockType = 'subject' | 'cover' | 'heading' | 'text' | 'cta' | 'button' | 'file' | 'picture' | 'rule' | 'gap' | 'footer' | 'field' | 'submit' | 'trigger' | 'send' | 'pause' | 'tag' | 'notify' | 'end' | 'html'
export type Block = {
  type: BlockType; text: string; slot?: number; caption?: string; photo?: boolean; src?: string; rich?: string; plain?: string; url?: string; /** The id of a file people can ask for. `caption` keeps its title. */ file?: string
  fieldType?: string; required?: boolean; placeholder?: string; fromType?: BlockType
  fg?: string; bg?: string; size?: number; bold?: boolean; align?: string; pad?: number; radius?: number; width?: number; height?: number
}
