/** The shape of a mail block. Types only, so the server can share it. */
export type BlockType = 'subject' | 'cover' | 'heading' | 'text' | 'cta' | 'button' | 'file' | 'picture' | 'rule' | 'gap' | 'footer' | 'field' | 'submit' | 'trigger' | 'send' | 'pause' | 'tag' | 'notify' | 'end' | 'html'
export type Block = {
  type: BlockType; text: string; slot?: number; caption?: string; photo?: boolean; src?: string; rich?: string; plain?: string; url?: string; /** The id of a file that comes with the mail. `caption` keeps its title. */ file?: string; /** Only a button that asks for the file, instead of attaching it. */ ask?: boolean
  fieldType?: string; required?: boolean; placeholder?: string; fromType?: BlockType
  fg?: string; bg?: string; size?: number; bold?: boolean; align?: string; pad?: number; radius?: number; width?: number; height?: number
}
